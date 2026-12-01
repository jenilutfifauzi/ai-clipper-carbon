export type VisionModuleEvents = {
  onProgress: (params: VisionProgress) => void;
};

/** How far a run has got: frames detected, or Matte frames written. At most five times a second. */
export type VisionProgress = {
  runId: string;
  done: number;
};

export type FaceRunOptions = {
  /** The decoded frames' size (rgb24). */
  width: number;
  height: number;
  /** Seconds between the frames read (analysis.py's step_secs), for their timestamps. */
  stepSecs: number;
  /** MediaPipe's min_detection_confidence. */
  confidence: number;
};

export type MatteRunOptions = {
  /** The Matte's size: the decoded frames' (rgb24) and the alphas' (gray). */
  width: number;
  height: number;
  /** How many alphas the piece holds, and how many frames of warm-up come before them. */
  count: number;
  warm: number;
};

export type MatteRunResult = {
  /** Frames read from the decoder, and alphas written (before the last was held up to `count`). */
  read: number;
  written: number;
};
