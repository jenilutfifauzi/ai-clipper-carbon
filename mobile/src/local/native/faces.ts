// The phone's face detector (spec slice 5): analysis.py's Face Detector, MediaPipe's BlazeFace on
// every `step`-th frame of a range, decoded at `width` x `height`. Each sampled frame's time (seconds
// into the range, rounded as detect_faces rounds it) and its faces as boxes on the Source (x, y,
// width, height, rounded to 0.1 px) with their scores (to 0.001). The native detector replaces this
// body; until then it isn't available.

export interface FaceOptions {
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  start: number;
  duration: number;
  step: number;
  stepSecs: number;
  confidence: number;
}

export type DetectedFrame = { at: number; faces: [x: number, y: number, w: number, h: number, score: number][] };

export async function detectFaces(
  _source: string,
  _options: FaceOptions,
  _onProgress?: (done: number) => void,
  _signal?: AbortSignal,
): Promise<DetectedFrame[]> {
  throw new Error("face detection isn't available on the phone yet");
}
