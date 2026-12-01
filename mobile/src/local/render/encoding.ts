// Export Settings and the encoding rules (backend/app/encoding.py, docs/adr/0021): how a Clip is
// encoded as a set of Export Settings says, from them and the frame rate it is made at: the output's
// size, the target video bitrate, each encoder's codec arguments and a file's estimated size. Pure.

import { REFERENCE } from "./canvas.ts";
import { floorDiv, pyRound, pyStr } from "./py.ts";

// Every Clip's sound: AAC at this bitrate, in kb/s.
export const AUDIO_KBPS = 192;
export const SOFTWARE_PRESET = "fast";
export const SVT_PRESET = 8;

export type Resolution = 720 | 1080 | 1440 | 2160;
export const RESOLUTIONS: Resolution[] = [720, 1080, 1440, 2160];
export const FRAME_RATES = [23.976, 24, 25, 29.97, 30, 50, 59.94, 60];
export type Loudness = -14 | -16;

export type Codec = "h264" | "hevc" | "av1";
export const CODECS: Codec[] = ["h264", "hevc", "av1"];
export type Quality = "high" | "recommended" | "smallest";
export type RateMode = "vbr" | "cbr";

export interface Bitrate {
  mode: RateMode;
  kbps: number;
}

export interface ExportSettings {
  codec: Codec;
  resolution: Resolution;
  // null for the Source's.
  fps: number | null;
  quality: Quality;
  bitrate: Bitrate | null;
  // null for none: the mix is left as it is.
  loudness: Loudness | null;
}

// The defaults: the "Shorts / TikTok / Reels" Preset's.
export const EXPORT_SETTINGS: ExportSettings = { codec: "h264", resolution: 1080, fps: null, quality: "recommended", bitrate: null, loudness: -14 };

// Export Settings from their JSON, the fields left out at their defaults.
export function exportSettings(fields: Partial<ExportSettings> = {}): ExportSettings {
  return { ...EXPORT_SETTINGS, ...fields };
}

// The frame rate must be one of FRAME_RATES (FrameRate's validator).
export function listedRate(fps: number): number {
  if (!FRAME_RATES.includes(fps)) {
    throw new Error(`The frame rate must be one of ${FRAME_RATES.map((rate) => (Number.isInteger(rate) ? String(rate) : pyStr(rate))).join(", ")}, got ${fps}`);
  }
  return fps;
}

export const TIER_CRF: Record<Quality, number> = { high: 16, recommended: 20, smallest: 26 };
export const MAX_RATE_FACTOR = 1.5;
export const SVT_CRF_OFFSET = 8;
export const TIER_MBPS: Record<Quality, number> = { high: 16, recommended: 8, smallest: 4 };
export const CODEC_FACTORS: Record<Codec, number> = { h264: 1.0, hevc: 0.6, av1: 0.5 };

// The output's width and height for a plan whose Canvas is `frame`: its shape, its short side the
// resolution, each side even.
export function outputSize(settings: ExportSettings, frame: [number, number]): [number, number] {
  const [width, height] = frame;
  const k = settings.resolution / Math.min(width, height);
  return [pyRound((width * k) / 2) * 2, pyRound((height * k) / 2) * 2];
}

export function targetKbps(settings: ExportSettings, fps: number, frame: [number, number]): number {
  if (settings.bitrate !== null) return settings.bitrate.kbps;
  const [width, height] = outputSize(settings, frame);
  const mbps =
    ((((TIER_MBPS[settings.quality] * width * height) / (REFERENCE[0] * REFERENCE[1])) * Math.max(fps, 30)) / 30) * CODEC_FACTORS[settings.codec];
  return pyRound(mbps * 1000);
}

export function estimatedBytes(settings: ExportSettings, fps: number, secs: number, frame: [number, number]): number {
  return pyRound(((targetKbps(settings, fps, frame) + AUDIO_KBPS) * 1000 * secs) / 8);
}

export interface EncoderArgs {
  args: string[];
  bitrate_fallback: boolean;
}

// The arguments that make `encoder` encode the Clip as `settings` say at `fps`.
export function encoderArgs(settings: ExportSettings, fps: number, encoder: string, frame: [number, number]): EncoderArgs {
  const target = targetKbps(settings, fps, frame);
  const cbr = settings.bitrate !== null && settings.bitrate.mode === "cbr";
  const tag = { h264: ["-profile:v", "high"], hevc: ["-tag:v", "hvc1"], av1: [] as string[] }[settings.codec];
  const crf = TIER_CRF[settings.quality];
  const cap = spelled(pyRound(target * MAX_RATE_FACTOR));
  if (encoder === "libx264" || encoder === "libx265") {
    const held = encoder === "libx264" ? "nal-hrd=cbr" : "strict-cbr=1:log-level=error";
    let limits: string[];
    if (cbr) {
      const rate = spelled(target);
      limits = ["-b:v", rate, "-minrate", rate, "-maxrate", rate, "-bufsize", rate, `-${encoder.slice(3)}-params`, held];
    } else {
      limits = ["-crf", String(crf), "-maxrate", cap, "-bufsize", cap];
      if (encoder === "libx265") limits.push("-x265-params", "log-level=error");
    }
    return { args: ["-c:v", encoder, "-preset", SOFTWARE_PRESET, ...limits, ...tag], bitrate_fallback: false };
  }
  if (encoder === "libsvtav1") {
    const limits = cbr ? ["-b:v", spelled(target)] : ["-crf", String(crf + SVT_CRF_OFFSET), "-maxrate", cap, "-bufsize", cap];
    return { args: ["-c:v", encoder, "-preset", String(SVT_PRESET), ...limits, ...tag], bitrate_fallback: cbr };
  }
  return { args: ["-c:v", encoder, "-b:v", spelled(target), ...tag], bitrate_fallback: cbr };
}

// A bitrate as ffmpeg takes it: in Mb/s when it is whole ones, else kb/s.
function spelled(kbps: number): string {
  return kbps % 1000 === 0 ? `${floorDiv(kbps, 1000)}M` : `${kbps}k`;
}
