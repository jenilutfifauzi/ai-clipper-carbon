// Video Effects (backend/app/video_effects.py): the catalogue of treatments a picture's stack names,
// and the ffmpeg chain a stack is drawn through, built as the backend builds it, filter for filter.
// The catalogue's listing and the checking of a stack are the library's (stores/libraryValidation.ts,
// assets/backend/video-effects.json); here is what the planner and the renderer draw with.

import type { Setting } from "./audioEffects.ts";
import { fixed, fmtG, pyMod, pyRound } from "./py.ts";

export const VIDEO_EFFECTS_MAX = 20;
export const KIND = "video";
export const PIXELS = "px";
export const EFFECTS_FORMAT = "yuva444p";

export type Category = "Blur" | "Distort" | "Light" | "Stylize" | "Cutout";
const CATEGORIES: Category[] = ["Blur", "Distort", "Light", "Stylize", "Cutout"];

// Where a picture's own time is on the timestamps of the frames its stack is drawn on.
export interface Clock {
  start: number;
  rate: number;
}

export const CLOCK: Clock = { start: 0, rate: 1 };

// Clock.of: an ffmpeg expression of the picture's own time from `t`.
export function clockOf(clock: Clock, t = "t"): string {
  const time = clock.start ? `(${t}-${fmtG(clock.start, 6)})` : t;
  return clock.rate === 1 ? time : `${time}*${fmtG(clock.rate, 6)}`;
}

export type Value = number | string;
type Build = (params: Record<string, Value>, size: [number, number], clock: Clock, frame: [number, number]) => string[];

export interface Effect {
  id: string;
  name: string;
  category: Category;
  order: number;
  description: string;
  settings: Setting[];
  build: Build;
  timed: boolean;
}

export interface VideoEffect {
  id: string;
  params: Record<string, number | string>;
  enabled: boolean;
}

export class EffectNotFound extends Error {}

const num = (value: Value): number => Number(value);

function setting(key: string, label: string, min: number, max: number, defaultValue: number, step: number, unit = "", intensity = false): Setting {
  return { key, label, min, max, default: defaultValue, step, unit, intensity, type: "number" } as unknown as Setting;
}

function colourSetting(key: string, label: string, defaultValue: string): Setting {
  return { key, label, min: 0, max: 0, default: defaultValue, step: 0, unit: "", intensity: false, type: "color" } as unknown as Setting;
}

const settingUnit = (each: Setting) => (each as unknown as { unit: string }).unit;
const settingKey = (each: Setting) => (each as unknown as { key: string }).key;

// Blur

function gaussianBlur(params: Record<string, Value>): string[] {
  return [`gblur=sigma=${fixed(num(params.radius), 3)}`];
}

function motionBlur(params: Record<string, Value>): string[] {
  return [`dblur=angle=${fmtG(pyMod(-num(params.angle), 360))}:radius=${fixed(num(params.length), 3)}`];
}

// Distort

function pixelate(params: Record<string, Value>): string[] {
  const block = Math.min(Math.max(pyRound(num(params.size)), 1), 1024);
  return [`pixelize=w=${block}:h=${block}:mode=avg`];
}

function chromaticAberration(params: Record<string, Value>, size: [number, number]): string[] {
  const [width, height] = size;
  const k = num(params.shift) / (0.5 * width);
  const red = [pyRound(width * (1 + k)), pyRound(height * (1 + k))];
  const blue = [Math.max(1, pyRound(width * Math.max(1 - k, 0.01))), Math.max(1, pyRound(height * Math.max(1 - k, 0.01)))];
  const left = Math.floor((width - blue[0]) / 2);
  const top = Math.floor((height - blue[1]) / 2);
  const right = width - blue[0] - left;
  const bottom = height - blue[1] - top;
  return [
    `format=gbrap,setsar=1,split=3[all][r][b];` +
      `[r]extractplanes=r,scale=${red[0]}:${red[1]},setsar=1,crop=${width}:${height}[red];` +
      `[b]extractplanes=b,scale=${blue[0]}:${blue[1]},setsar=1,pad=${width}:${height}:${left}:${top},` +
      `fillborders=left=${left}:right=${right}:top=${top}:bottom=${bottom}:mode=smear[blue];` +
      `[all]extractplanes=g+a[green][alpha];` +
      `[green][blue][red][alpha]mergeplanes=mapping=0x00102030:format=gbrap,format=${EFFECTS_FORMAT}`,
  ];
}

function fisheye(params: Record<string, Value>, size: [number, number]): string[] {
  const [width, height] = size;
  const s = (num(params.strength) / 100) * 0.3;
  const kept = [Math.max(1, pyRound(width * (1 - s))), Math.max(1, pyRound(height * (1 - s)))];
  const f = Math.max(kept[0] / width, kept[1] / height);
  const stage = `lenscorrection=k1=${fixed((1 - f) / f ** 3, 6)}:i=bilinear,crop=${kept[0]}:${kept[1]},scale=${width}:${height},setsar=1`;
  return [`${stage},${stage}`];
}

// Light

export const GLOW_SIGMA = 16.0;
export const BLOOM_SIGMA = 12.0;

function screened(size: [number, number], frame: [number, number], sigma: number, light: string, over: string): string[] {
  const [width, height] = size;
  const spread = (sigma * Math.max(width / frame[0], height / frame[1])) / 4;
  const quarter = `${Math.max(1, pyRound(width / 4))}:${Math.max(1, pyRound(height / 4))}`;
  return [
    `format=gbrap,setsar=1,split[base][light];` +
      `[light]scale=${quarter},${light}${light ? "," : ""}gblur=sigma=${fixed(spread, 3)},scale=${width}:${height},setsar=1[glow];` +
      `[base][glow]blend=c0_mode=screen:c1_mode=screen:c2_mode=screen:${over}c3_mode=normal,format=${EFFECTS_FORMAT}`,
  ];
}

function glow(params: Record<string, Value>, size: [number, number], _clock: Clock, frame: [number, number]): string[] {
  const amount = num(params.amount) / 100;
  const over = [0, 1, 2].map((plane) => `c${plane}_opacity=${fixed(amount, 4)}:`).join("");
  return screened(size, frame, GLOW_SIGMA, "", over);
}

const LUMA = [0.2126, 0.7152, 0.0722];

function bloomPulse(params: Record<string, Value>, size: [number, number], clock: Clock, frame: [number, number]): string[] {
  const amount = num(params.amount) / 100;
  const speed = num(params.speed);
  const knee = "clip((val/255-0.55)/0.45,0,1)";
  const weight = `255*pow(${knee}*${knee}*(3-2*${knee}),2.4)`;
  const grey = [..."rgb"].flatMap((row) => [..."rgb"].map((column, i) => `${row}${column}=${LUMA[i]}`)).join(":");
  const strength = `${fixed(amount, 4)}*(0.6+0.4*sin(${clockOf(clock, "T")}*${fmtG(speed)}))`;
  const gains = ["rr", "gg", "bb"].map((gain) => `[expr] colorchannelmixer@pulse ${gain} ${strength}`).join(", ");
  const first = ["rr", "gg", "bb"].map((gain) => `${gain}=${fixed(amount * 0.6, 4)}`).join(":");
  const light =
    `split[colour][luma];[luma]colorchannelmixer=${grey},lutrgb=r='${weight}':g='${weight}':b='${weight}'[weight];` +
    `[colour][weight]blend=c0_mode=multiply:c1_mode=multiply:c2_mode=multiply:c3_mode=normal,` +
    `sendcmd=c='0 ${gains}',colorchannelmixer@pulse=${first}`;
  return screened(size, frame, BLOOM_SIGMA, light, "");
}

// Stylize

function posterize(params: Record<string, Value>): string[] {
  const steps = pyRound(num(params.levels)) - 1;
  const table = `round(val*${steps}/255)*255/${steps}`;
  return [`format=gbrap,lutrgb=r='${table}':g='${table}':b='${table}',format=${EFFECTS_FORMAT}`];
}

function filmGrain(params: Record<string, Value>): string[] {
  return [`noise=c0s=${Math.min(100, pyRound(2 * num(params.amount)))}:c0f=t+u`];
}

// Cutout

function hexRgb(colour: string): [number, number, number] {
  return [parseInt(colour.slice(1, 3), 16) / 255, parseInt(colour.slice(3, 5), 16) / 255, parseInt(colour.slice(5, 7), 16) / 255];
}

export function chroma(red: number, green: number, blue: number): [number, number] {
  return [-0.1146 * red - 0.3854 * green + 0.5 * blue, 0.5 * red - 0.4542 * green - 0.0458 * blue];
}

const YCBCR = "scale=out_color_matrix=bt709:out_range=full,format=yuv444p";

function smoothstep(edge: string, width: string, value: string): string {
  return `st(0,clip((${value}-${edge})/${width},0,1));ld(0)*ld(0)*(3-2*ld(0))`;
}

function chromaKey(params: Record<string, Value>): string[] {
  const [keyCb, keyCr] = chroma(...hexRgb(String(params.color)));
  const similarity = num(params.similarity) / 100;
  const softness = Math.max(num(params.softness) / 100, 0.001);
  const distance = `hypot((x-128)/255-(${fixed(keyCb, 6)}),(y-128)/255-(${fixed(keyCr, 6)}))/0.7071`;
  const keep = `255*(${smoothstep(fixed(similarity, 4), fixed(softness, 4), distance)})`;
  const reach = Math.hypot(keyCb, keyCr);
  const towards = reach > 1e-4 ? [keyCb / reach, keyCr / reach] : [0.0, 0.0];
  const lean = [1.5748 * towards[1], -0.1873 * towards[0] - 0.4681 * towards[1], 1.8556 * towards[0]];
  const spill = num(params.spill) / 100;
  const amount = `clip(${fixed(255 * spill, 4)}*max((x-128)/255*(${fixed(towards[0], 6)})+(y-128)/255*(${fixed(towards[1], 6)}),0),0,255)`;
  const cleaned = [..."rgb"].map((plane, i) => `[${plane}][${plane}amount]lut2=c0='clip(x-y*(${fixed(lean[i], 6)}),0,255)'[${plane}clean]`);
  return [
    `format=gbrap,split[picture][measured];[measured]${YCBCR},extractplanes=u+v[cb][cr];` +
      `[cb]split[cbkey][cbspill];[cr]split[crkey][crspill];` +
      `[cbkey][crkey]lut2=c0='${keep}'[keep];[cbspill][crspill]lut2=c0='${amount}',split=3[ramount][gamount][bamount];` +
      `[picture]extractplanes=r+g+b+a[r][g][b][a];${cleaned.join(";")};[keep][a]lut2=c0='x*y/255'[alpha];` +
      `[gclean][bclean][rclean][alpha]mergeplanes=mapping=0x00102030:format=gbrap,format=${EFFECTS_FORMAT}`,
  ];
}

function lumaKey(params: Record<string, Value>): string[] {
  const threshold = num(params.threshold) / 100;
  const softness = Math.max(num(params.softness) / 100, 0.001);
  const level = "x/255";
  const keep =
    num(params.invert) > 0.5
      ? `(1-(${smoothstep(fixed(threshold, 4), fixed(softness, 4), level)}))`
      : `(${smoothstep(fixed(threshold - softness, 4), fixed(softness, 4), level)})`;
  return [
    `format=gbrap,split[picture][measured];[measured]${YCBCR},extractplanes=y[luma];` +
      `[picture]split[colour][own];[own]extractplanes=a[a];[luma][a]lut2=c0='y*${keep}'[alpha];` +
      `[colour][alpha]alphamerge,format=${EFFECTS_FORMAT}`,
  ];
}

function effect(id: string, name: string, category: Category, order: number, description: string, settings: Setting[], build: Build, timed = false): Effect {
  return { id, name, category, order, description, settings, build, timed };
}

const EFFECTS: Effect[] = [
  effect("gaussian-blur", "Gaussian blur", "Blur", 10, "A soft, even blur.", [setting("radius", "Radius", 1, 50, 10, 1, PIXELS, true)], gaussianBlur),
  effect(
    "motion-blur", "Motion blur", "Blur", 20, "A streak along a line, as if the camera panned.",
    [setting("length", "Length", 2, 60, 18, 1, PIXELS, true), setting("angle", "Angle", -90, 90, 0, 1, "°")],
    motionBlur,
  ),
  effect("pixelate", "Pixelate", "Distort", 10, "Big square pixels.", [setting("size", "Size", 2, 64, 16, 1, PIXELS, true)], pixelate),
  effect(
    "chromatic-aberration", "Chromatic aberration", "Distort", 20,
    "Red and blue pulled apart towards the edges, the colour fringing of a cheap lens.",
    [setting("shift", "Shift", 1, 24, 4, 1, PIXELS, true)], chromaticAberration,
  ),
  effect("fisheye", "Fisheye", "Distort", 30, "The bulge of a very wide lens.", [setting("strength", "Strength", 5, 100, 50, 1, "%", true)], fisheye),
  effect("glow", "Glow", "Light", 10, "A soft bloom around the bright parts of the picture.", [setting("amount", "Amount", 10, 100, 45, 1, "%", true)], glow),
  effect(
    "bloom-pulse", "Bloom pulse", "Light", 20, "A soft bloom over the highlights that breathes in and out.",
    [setting("amount", "Amount", 0, 100, 50, 1, "%", true), setting("speed", "Speed", 0.5, 5, 2, 0.1)],
    bloomPulse, true,
  ),
  effect("posterize", "Posterize", "Stylize", 10, "Flat bands of colour, like a screen print.", [setting("levels", "Levels", 2, 8, 4, 1, "", true)], posterize),
  effect("film-grain", "Film grain", "Stylize", 20, "Dancing grain, the texture of film stock.", [setting("amount", "Amount", 2, 40, 12, 1, "", true)], filmGrain, true),
  effect(
    "chroma-key", "Chroma key", "Cutout", 10, "Takes out a screen's colour, green by default, so what is under the picture shows.",
    [
      colourSetting("color", "Key colour", "#00B140"),
      setting("similarity", "Similarity", 1, 60, 30, 1, "%", true),
      setting("softness", "Softness", 0, 50, 10, 1, "%"),
      setting("spill", "Spill", 0, 100, 50, 1, "%"),
    ],
    chromaKey,
  ),
  effect(
    "luma-key", "Luma key", "Cutout", 20, "Takes out the dark of the picture, a logo's black, or inverted, the light.",
    [setting("threshold", "Threshold", 0, 100, 10, 1, "%", true), setting("softness", "Softness", 0, 50, 10, 1, "%"), setting("invert", "Invert", 0, 1, 0, 1)],
    lumaKey,
  ),
];
const BY_ID = new Map(EFFECTS.map((each) => [each.id, each]));

export function effects(): Effect[] {
  return [...EFFECTS].sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category) || a.order - b.order);
}

export function getEffect(effectId: string): Effect {
  const found = BY_ID.get(effectId);
  if (!found) throw new EffectNotFound(effectId);
  return found;
}

// Effect.keys: a Cutout effect, an Overlay's only.
export const effectKeys = (each: Effect): boolean => each.category === "Cutout";

export function enabledVideoEffects(stack: VideoEffect[]): VideoEffect[] {
  return stack.filter((applied) => applied.enabled);
}

// `stack` with its size settings times `scale`, to the thousandth.
export function scaledEffects(stack: VideoEffect[], scale: number): VideoEffect[] {
  return stack.map((applied) => {
    const found = BY_ID.get(applied.id);
    const sizes = new Set(found ? found.settings.filter((each) => settingUnit(each) === PIXELS).map(settingKey) : []);
    const params: Record<string, number | string> = {};
    for (const [key, value] of Object.entries(applied.params)) params[key] = sizes.has(key) ? pyRound((value as number) * scale, 3) : value;
    return { ...applied, params };
  });
}

export function changesWithTime(stack: VideoEffect[]): boolean {
  return enabledVideoEffects(stack).some((applied) => BY_ID.get(applied.id)?.timed ?? false);
}

export function videoEffectChain(
  stack: VideoEffect[],
  size: [number, number],
  enable: string | null = null,
  label = "vfx",
  clock: Clock = CLOCK,
  options: { frame: [number, number] },
): string[] {
  const parts = enabledVideoEffects(stack).flatMap((applied, i) =>
    getEffect(applied.id)
      .build(applied.params, size, clock, options.frame)
      .map((part) => labelled(part, `${label}${i}_`)),
  );
  if (!parts.length) return [];
  return [`format=${EFFECTS_FORMAT}`, ...(enable === null ? parts : parts.map((part) => enabled(part, enable)))];
}

function labelled(part: string, prefix: string): string {
  const withLabels = part.replace(/\[(?!expr\])([A-Za-z]\w*)\]/g, (_, name: string) => `[${prefix}${name}]`);
  return withLabels.replace(/@([A-Za-z]\w*)/g, (_, name: string) => `@${prefix}${name}`);
}

function enabled(part: string, enable: string): string {
  if (part.includes("[") || part.includes(";") || part.includes(",")) return part;
  return `${part}${part.includes("=") ? ":" : "="}enable='${enable}'`;
}
