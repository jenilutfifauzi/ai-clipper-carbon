// The render tunings of backend/app/config.py, at their defaults (Linux's: software encoders): how
// Clips are encoded (RenderTuning), how previews and proxies are (PreviewTuning), how a range is
// analysed (AnalysisTuning), how the camera follows faces (CameraTuning) and how music ducks under
// speech (DuckTuning). None is read from the environment on the server either.
//
// Python keeps a default's literal type, whatever the annotation: `keyframe_secs: float = 2` is the
// int 2 and prints "2" in an f-string. Each field notes which it is where it differs from its
// annotation (INT), so that a port prints it as Python does: String(value) for an int, pyStr for a float.

export interface RenderTuning {
  encoders: string[];
  hevc_encoders: string[];
  av1_encoders: string[];
  keyframe_secs: number;
  true_peak_db: number;
  loudness_range: number;
  audio_rate: number;
  poster_secs: number;
  blur_shrink: number;
  blur_sigma: number;
  blur_brightness: number;
}

// The phone's FFmpegKit (full-gpl) has libx264 and libx265, as Linux's ffmpeg does; it has no SVT-AV1,
// so an AV1 export fails there as it does on a server without it.
export const RENDER_TUNING: RenderTuning = {
  encoders: ["libx264"],
  hevc_encoders: ["libx265"],
  av1_encoders: ["libsvtav1"],
  keyframe_secs: 2, // INT
  true_peak_db: -1.5,
  loudness_range: 11, // INT
  audio_rate: 48_000,
  poster_secs: 1, // INT
  blur_shrink: 4,
  blur_sigma: 10, // INT
  blur_brightness: -0.1,
};

// RenderTuning.codec_encoders: the encoders of an Export Settings' codec, in the order they are tried.
export function codecEncoders(tuning: RenderTuning, codec: string): string[] {
  const encoders: Record<string, string[]> = { h264: tuning.encoders, hevc: tuning.hevc_encoders, av1: tuning.av1_encoders };
  const found = encoders[codec];
  if (!found) throw new Error(`Unknown codec ${codec}`);
  return found;
}

export interface PreviewTuning {
  encoders: string[];
  short_side: number;
  bitrate: string;
  x264_crf: number;
  x264_preset: string;
  keyframe_secs: number;
  audio_bitrate: string;
}

export const PREVIEW_TUNING: PreviewTuning = {
  encoders: ["libx264"],
  short_side: 720,
  bitrate: "2M",
  x264_crf: 26,
  x264_preset: "veryfast",
  keyframe_secs: 1, // INT
  audio_bitrate: "128k",
};

export interface AnalysisTuning {
  scene_threshold: number;
  face_width: number;
  face_step: number;
  face_confidence: number;
}

// scene_threshold: INT
export const ANALYSIS_TUNING: AnalysisTuning = { scene_threshold: 10, face_width: 640, face_step: 3, face_confidence: 0.5 };

export interface CameraTuning {
  match_distance: number;
  score_decay: number;
  stickiness: number;
  cooldown_frames: number;
  dead_zone: number;
  confirmations: number;
  spring_rate: number;
  max_speed: number;
}

// stickiness, spring_rate: INT
export const CAMERA_TUNING: CameraTuning = {
  match_distance: 0.15,
  score_decay: 0.85,
  stickiness: 3,
  cooldown_frames: 30,
  dead_zone: 0.25,
  confirmations: 3,
  spring_rate: 10,
  max_speed: 1.5,
};

export interface DuckTuning {
  lead_secs: number;
  release_secs: number;
  bridge_secs: number;
}

export const DUCK_TUNING: DuckTuning = { lead_secs: 0.25, release_secs: 0.5, bridge_secs: 0.8 };
