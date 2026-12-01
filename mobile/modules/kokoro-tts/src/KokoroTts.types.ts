/** A loaded Kokoro engine: its sample rate and how many speakers its voices.bin has. */
export type KokoroLoaded = {
  sampleRate: number;
  speakers: number;
};

/** A sentence read into a mono 16-bit WAV: how many samples it has, at what rate. */
export type KokoroRead = {
  samples: number;
  sampleRate: number;
};
