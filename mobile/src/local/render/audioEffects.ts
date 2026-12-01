// Audio Effects (backend/app/audio_effects.py, docs/adr/0017): the catalogue of sound treatments an
// item's stack names, and the ffmpeg chain a stack is heard through, built as the backend builds it.
// Normalize loudness gets its gain from the renderer's measurement (MEASURED_GAIN, Renderer.levelled).

import { fixed, fmtG, pyRound, pyStr } from "./py.ts";

export const AUDIO_EFFECTS_MAX = 20;

export type Group = "Clean" | "Voice" | "Tone" | "Space";
export const GROUPS: Group[] = ["Clean", "Voice", "Tone", "Space"];

// A setting's types: a number (every Audio Effect's), or a colour, `#RRGGBB` (a Video Effect's key).
export const NUMBER = "number";
export const COLOUR = "color";

export interface Setting {
  key: string;
  label: string;
  min: number;
  max: number;
  default: number | string;
  step: number;
  unit: string;
  intensity: boolean;
  type: string;
}

export function setting(
  key: string,
  label: string,
  min: number,
  max: number,
  defaultValue: number | string,
  step: number,
  unit = "",
  options: { intensity?: boolean; type?: string } = {},
): Setting {
  return { key, label, min, max, default: defaultValue, step, unit, intensity: options.intensity ?? false, type: options.type ?? NUMBER };
}

// Setting.listed: as the catalogue lists it.
export function settingListed(each: Setting): Record<string, unknown> {
  if (each.type === COLOUR) return { key: each.key, label: each.label, type: COLOUR, default: each.default, intensity: each.intensity };
  const { type: _, ...rest } = each;
  return rest;
}

export function colourSetting(key: string, label: string, defaultValue: string): Setting {
  return setting(key, label, 0, 0, defaultValue, 0, "", { type: COLOUR });
}

export type Build = (params: Record<string, number>, rate: number) => string[];

export interface Effect {
  id: string;
  name: string;
  group: Group;
  order: number;
  description: string;
  settings: Setting[];
  build: Build;
}

export const effectSetting = (effect: Effect, key: string): Setting | null => effect.settings.find((each) => each.key === key) ?? null;

// An Audio Effect applied to an item.
export interface AudioEffect {
  id: string;
  params: Record<string, number>;
  enabled: boolean;
}

export class EffectNotFound extends Error {}
export class Unmeasured extends Error {}

// A limiter holding the sound under `limit` (a float) of full scale.
const held = (limit: number) => `alimiter=limit=${pyStr(limit)}:level=0:latency=1`;

function shifted(semitones: number, rate: number): string[] {
  const ratio = 2 ** (semitones / 12);
  if (ratio === 1) return [];
  return [`aresample=${rate}`, `asetrate=${pyRound(rate * ratio)}`, `aresample=${rate}`, `atempo=${fixed(1 / ratio, 8)}`];
}

function taps(delays: number[], decays: number[], scale: number, outGain: number): string {
  return (
    `aecho=in_gain=0.8:out_gain=${pyStr(outGain)}:delays=${delays.map((delay) => String(pyRound(delay * scale))).join("|")}` +
    `:decays=${decays.map((decay) => fixed(decay, 3)).join("|")}`
  );
}

export const NORMALIZE = "normalize";
export const MEASURED_GAIN = "gain";
export const MEASURED_DIR = "effected/loudness";
export const NORMALIZE_PEAK_DB = -1.5;

function normalize(params: Record<string, number>, rate: number): string[] {
  if (!(MEASURED_GAIN in params)) throw new Unmeasured("Normalize loudness needs its item's sound measured first");
  const peak = 10 ** (NORMALIZE_PEAK_DB / 20);
  return [`volume=${fixed(params[MEASURED_GAIN], 2)}dB`, `aresample=${4 * rate}`, held(pyRound(peak, 4)), `aresample=${rate}`];
}

export function normalizeGain(loudness: number | null, target: number): number {
  return loudness === null ? 0.0 : target - loudness;
}

const size = (defaultValue: number) => [setting("size", "Size", 0, 100, defaultValue, 1, "%", { intensity: true })];
const gain = (defaultValue: number) => [setting("gain", "Gain", 0, 12, defaultValue, 0.5, "dB", { intensity: true })];
const one = (key: string, label: string, min: number, max: number, def: number, step: number, unit = "") => [
  setting(key, label, min, max, def, step, unit, { intensity: true }),
];

const EFFECTS: Effect[] = [
  {
    id: "denoise", name: "Reduce noise", group: "Clean", order: 10, description: "Takes the steady hum and hiss out from under the sound.",
    settings: one("strength", "Strength", 0, 100, 50, 1, "%"),
    build: (params) => {
      const strength = params.strength / 100;
      return [`afftdn=nf=${fixed(-20 - 30 * strength, 1)}:nr=${fixed(6 + 30 * strength, 1)}`];
    },
  },
  {
    id: "enhance-voice", name: "Enhance voice", group: "Clean", order: 20,
    description: "Clears the room out of a voice: rumble, hiss, sibilance and uneven level.",
    settings: one("amount", "Amount", 0, 100, 60, 1, "%"),
    build: (params) => {
      const amount = params.amount / 100;
      return [
        "highpass=f=80", `afftdn=nf=${fixed(-25 - 20 * amount, 1)}:nr=${fixed(6 + 18 * amount, 1)}`, `deesser=i=${fixed(0.5 * amount, 2)}`,
        `acompressor=threshold=${fixed(0.5 - 0.3 * amount, 2)}:ratio=${fixed(2 + 2 * amount, 1)}:attack=15:release=120`, held(0.95),
      ];
    },
  },
  {
    id: NORMALIZE, name: "Normalize loudness", group: "Clean", order: 30,
    description: "Brings the sound to one loudness: measured up to here in the stack, then one steady gain to the target.",
    settings: one("target", "Target", -30, -12, -23, 1, "LUFS"),
    build: normalize,
  },
  {
    id: "pitch", name: "Pitch", group: "Voice", order: 10, description: "Up or down by semitones, the length untouched.",
    settings: one("semitones", "Semitones", -12, 12, 0, 0.5, "st"),
    build: (params, rate) => shifted(params.semitones, rate),
  },
  {
    id: "sweet", name: "Sweet", group: "Voice", order: 20, description: "Brighter, lighter and closer. At pitch 0, the pitch follows the amount.",
    settings: [setting("amount", "Amount", 0, 100, 65, 1, "%", { intensity: true }), setting("pitch", "Pitch", 0, 8, 0, 0.5, "st")],
    build: (params, rate) => {
      const strength = params.amount / 100;
      const semitones = params.pitch || 1 + 4 * strength;
      return [
        ...shifted(semitones, rate),
        "highpass=f=90", "equalizer=f=320:t=q:w=1:g=-1.5",
        `equalizer=f=4000:t=q:w=0.8:g=${fixed(1 + 5 * strength, 2)}`, `equalizer=f=11000:t=q:w=0.7:g=${fixed(1 + 6.5 * strength, 2)}`,
        "compand=attacks=0.01:decays=0.2:points=-80/-80|-30/-25|-18/-13|-8/-5|0/-1.5:soft-knee=5",
        `deesser=i=${fixed(0.2 + 0.3 * strength, 3)}:m=0.45:f=0.55`,
        `aecho=in_gain=0.8:out_gain=0.8:delays=35:decays=${fixed(0.01 + 0.05 * strength, 3)}`,
        held(0.94),
      ];
    },
  },
  {
    id: "deep", name: "Deep", group: "Voice", order: 30, description: "Lower and fuller, the length untouched.",
    settings: [setting("pitch", "Pitch", -8, -1, -3, 0.5, "st", { intensity: true }), setting("body", "Body", 0, 8, 3, 0.5, "dB")],
    build: (params, rate) => [
      ...shifted(params.pitch, rate),
      "highpass=f=50", `equalizer=f=150:t=q:w=1:g=${fixed(params.body, 2)}`, "equalizer=f=2500:t=q:w=0.9:g=-1.5", held(0.94),
    ],
  },
  {
    id: "chipmunk", name: "Chipmunk", group: "Voice", order: 40, description: "Higher and squeakier, the length untouched.",
    settings: one("pitch", "Pitch", 3, 12, 7, 0.5, "st"),
    build: (params, rate) => [...shifted(params.pitch, rate), "highpass=f=120", held(0.94)],
  },
  {
    id: "robot", name: "Robot", group: "Voice", order: 50, description: "Metallic and modulated.",
    settings: one("depth", "Depth", 1, 10, 5, 0.5),
    build: (params) => [
      `aphaser=type=t:speed=${fixed(0.5 + params.depth * 0.15, 2)}:decay=0.6`,
      "flanger=delay=2:depth=4:speed=0.8", "equalizer=f=1800:t=q:w=1.2:g=3", held(0.94),
    ],
  },
  {
    id: "megaphone", name: "Megaphone", group: "Voice", order: 60, description: "Harsh and mid-heavy, through a handheld horn.",
    settings: one("drive", "Drive", 1, 10, 5, 0.5),
    build: (params) => ["highpass=f=500", "lowpass=f=3000", `equalizer=f=1600:t=q:w=2:g=${fixed(3 + params.drive * 0.8, 2)}`, held(0.88)],
  },
  {
    id: "whisper", name: "Whisper", group: "Voice", order: 70, description: "Airy and breathy: less low end, more presence.",
    settings: one("air", "Air", 1, 10, 5, 0.5),
    build: (params) => [
      "highpass=f=500", `equalizer=f=3200:t=q:w=1.4:g=${fixed(2 + params.air * 0.6, 2)}`,
      `equalizer=f=7500:t=q:w=1.2:g=${fixed(1 + params.air * 0.5, 2)}`, held(0.92),
    ],
  },
  { id: "bass", name: "Bass", group: "Tone", order: 10, description: "More low end.", settings: gain(5), build: (params) => [`bass=g=${fixed(params.gain, 2)}:f=110:w=0.6`, held(0.95)] },
  { id: "treble", name: "Treble", group: "Tone", order: 20, description: "More sparkle.", settings: gain(4), build: (params) => [`treble=g=${fixed(params.gain, 2)}:f=9000:w=0.7`, held(0.95)] },
  {
    id: "bright", name: "Bright", group: "Tone", order: 30, description: "Air and presence: a lift above 6 kHz.", settings: gain(5),
    build: (params) => [`treble=g=${fixed(params.gain, 2)}:f=6000:w=0.8`, held(0.95)],
  },
  {
    id: "telephone", name: "Telephone", group: "Tone", order: 40, description: "The narrow band of a phone line.",
    settings: one("drive", "Drive", 0, 10, 3, 0.5),
    build: (params) => [
      "highpass=f=350:p=2", "highpass=f=350:p=2", "lowpass=f=3200:p=2", "lowpass=f=3200:p=2",
      `equalizer=f=1700:t=q:w=1.2:g=${fixed(2 + params.drive * 0.8, 2)}`, held(0.9),
    ],
  },
  {
    id: "radio", name: "Radio", group: "Tone", order: 50, description: "A small speaker on a long wave: a narrow band, a little crunch.",
    settings: one("noise", "Noise", 0, 100, 30, 1, "%"),
    build: (params) => ["highpass=f=300", "lowpass=f=3400", `acrusher=bits=${pyRound(16 - (params.noise / 100) * 12)}:mode=log:mix=0.6`, held(0.9)],
  },
  {
    id: "vinyl", name: "Vinyl", group: "Tone", order: 60, description: "Warm and band-limited, like an old record.",
    settings: one("warmth", "Warmth", 0, 10, 5, 0.5),
    build: (params) => ["highpass=f=250", "lowpass=f=5000", `equalizer=f=1200:t=q:w=1.5:g=${fixed(2 + params.warmth * 0.4, 2)}`, held(0.95)],
  },
  {
    id: "lofi", name: "Lo-fi", group: "Tone", order: 70, description: "A small old speaker: no top end, and a grain to the sound.",
    settings: one("bits", "Bits", 4, 12, 8, 1),
    build: (params) => ["lowpass=f=3200", `acrusher=bits=${pyRound(params.bits)}:mode=log:mix=0.8`, held(0.9)],
  },
  {
    id: "distorted", name: "Distorted", group: "Tone", order: 80, description: "Driven hard and clipped.",
    settings: one("drive", "Drive", 0, 100, 50, 1, "%"),
    build: (params) => {
      const drive = params.drive / 100;
      return [`volume=${fixed(1 + drive * 7, 2)}`, `acrusher=bits=6:mode=lin:mix=${fixed(drive * 0.7, 2)}`, held(0.85)];
    },
  },
  {
    id: "echo", name: "Echo", group: "Space", order: 10, description: "One repeat, fading.",
    settings: [setting("delay", "Delay", 0.05, 1, 0.25, 0.05, "s"), setting("decay", "Decay", 0.1, 0.9, 0.4, 0.05, "", { intensity: true })],
    build: (params) => [`aecho=in_gain=1:out_gain=0.75:delays=${pyRound(params.delay * 1000)}:decays=${fixed(params.decay, 3)}`],
  },
  {
    id: "room", name: "Room", group: "Space", order: 20, description: "A room's early reflections.", settings: size(40),
    build: (params) => [taps([23, 41, 67, 97], [0.32, 0.24, 0.17, 0.11], 0.4 + (params.size / 100) * 1.6, 0.88)],
  },
  {
    id: "hall", name: "Hall", group: "Space", order: 30, description: "A concert hall: long, even reflections.", settings: size(50),
    build: (params) => [taps([60, 110, 180, 270], [0.5, 0.4, 0.3, 0.2], 0.5 + (params.size / 100) * 1.5, 0.85)],
  },
  {
    id: "plate", name: "Plate", group: "Space", order: 40, description: "A studio plate: dense, bright and short.", settings: size(40),
    build: (params) => [taps([8, 17, 29, 43], [0.45, 0.35, 0.25, 0.15], 0.5 + (params.size / 100) * 1.5, 0.9)],
  },
  {
    id: "cathedral", name: "Cathedral", group: "Space", order: 50, description: "Stone and height: reflections that take a while to arrive.",
    settings: size(55),
    build: (params) => [taps([120, 230, 390, 600], [0.6, 0.5, 0.4, 0.3], 0.5 + (params.size / 100) * 1.5, 0.9)],
  },
  {
    id: "stadium", name: "Stadium", group: "Space", order: 60, description: "The far echoes of a vast arena.",
    settings: one("size", "Size", 1, 10, 6, 0.5),
    build: (params) => {
      const s = params.size;
      return [`aecho=in_gain=0.8:out_gain=0.88:delays=${pyRound(120 + s * 18)}|${pyRound(240 + s * 36)}:decays=0.450|0.280`, "lowpass=f=6500"];
    },
  },
  {
    id: "underwater", name: "Underwater", group: "Space", order: 70, description: "Under the surface: muffled, the low end swelling.",
    settings: one("depth", "Depth", 1, 10, 5, 0.5),
    build: (params) => {
      const depth = params.depth;
      return [
        `lowpass=f=${fixed(800 - depth * 40, 0)}:p=2`, `lowpass=f=${fixed(800 - depth * 40, 0)}:p=2`,
        `equalizer=f=200:t=q:w=2:g=${fixed(2 + depth * 0.3, 2)}`, held(0.92),
      ];
    },
  },
];

const BY_ID = new Map(EFFECTS.map((effect) => [effect.id, effect]));

export function effects(): Effect[] {
  return [...EFFECTS].sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || a.order - b.order);
}

export function getEffect(effectId: string): Effect {
  const found = BY_ID.get(effectId);
  if (!found) throw new EffectNotFound(effectId);
  return found;
}

export function catalogue(): Record<string, unknown>[] {
  return effects().map((effect) => ({
    id: effect.id, name: effect.name, group: effect.group, order: effect.order, description: effect.description,
    settings: effect.settings.map(settingListed),
  }));
}

// `stack`, each entry with every setting of its effect; Error naming `item` for a bad entry.
export function checkedEffects(stack: AudioEffect[], item: string): AudioEffect[] {
  if (stack.length > AUDIO_EFFECTS_MAX) throw new Error(`${item} has ${stack.length} audio effects; at most ${AUDIO_EFFECTS_MAX}`);
  return stack.map((applied, i) => {
    const where = `${item}'s audio_effects[${i}]`;
    const effect = BY_ID.get(applied.id);
    if (!effect) throw new Error(`${where}: there is no audio effect '${applied.id}' (list_assets kind audio_effects)`);
    for (const [key, value] of Object.entries(applied.params ?? {})) {
      const found = effectSetting(effect, key);
      if (found === null) {
        throw new Error(`${where} (${effect.id}) has no setting '${key}': its settings are ${effect.settings.map((each) => each.key).join(", ")}`);
      }
      if (!(Number.isFinite(value) && found.min <= value && value <= found.max)) {
        throw new Error(`${where} (${effect.id}) ${key} is ${fmtG(value)}; it is ${fmtG(found.min)} to ${fmtG(found.max)}`);
      }
    }
    const params: Record<string, number> = {};
    for (const each of effect.settings) params[each.key] = Number(applied.params?.[each.key] ?? each.default);
    return { id: effect.id, params, enabled: applied.enabled ?? true };
  });
}

export function enabledEffects(stack: AudioEffect[]): AudioEffect[] {
  return stack.filter((applied) => applied.enabled);
}

// The filters `stack` is heard through at `rate`, cut or padded to `length` seconds.
export function effectChain(stack: AudioEffect[], rate: number, length: number): string[] {
  const heard = enabledEffects(stack);
  if (!heard.length) return [];
  const built = heard.flatMap((applied) => getEffect(applied.id).build(applied.params, rate));
  return [...built, `apad=whole_dur=${fixed(length, 3)}`, `atrim=duration=${fixed(length, 3)}`];
}
