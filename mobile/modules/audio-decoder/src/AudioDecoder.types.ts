export type AudioDecoderModuleEvents = {
  onDecodeProgress: (params: DecodeProgressEvent) => void;
};

export type DecodeProgressEvent = {
  /** How far the decode has got through its range, from 0 to 1. */
  progress: number;
};

/** A 16 kHz mono 16-bit PCM WAV written by the module. */
export type WavInfo = {
  samples: number;
  sampleRate: number;
  /** In seconds. */
  duration: number;
};
