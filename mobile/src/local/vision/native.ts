// What the phone's Face Detector and Matte making need of the native module modules/vision, and how
// a run of it is driven beside the ffmpegs it reads frames from and writes frames to. FFmpegKit runs
// ffmpeg in this process with no stdout or stdin: where the backend pipes frames through a
// subprocess's stdout (stdin), ffmpeg is handed a named pipe the module made as its output (input)
// file, and the module reads (writes) the other end. Written with no runtime imports, so that the
// unit tests (test/local-vision.test.mjs) drive it with a fake module and a fake ffmpeg.

import type { FfmpegResult, FfmpegRunner } from "../native/ffmpeg.ts";
import { joinPath } from "../render/io.ts";

export interface VisionNative {
  makeRun(runId: string, pipes: string[]): void;
  ended(runId: string, pipe: string): void;
  cancel(runId: string): void;
  releaseRun(runId: string): void;
  detectFacesAsync(runId: string, pipe: string, options: { width: number; height: number; stepSecs: number; confidence: number }): Promise<number[][]>;
  matteAsync(
    runId: string,
    model: string,
    input: string,
    output: string,
    options: { width: number; height: number; count: number; warm: number },
  ): Promise<{ read: number; written: number }>;
  matteStillAsync(model: string, input: string, output: string, width: number, height: number): Promise<null>;
  releaseModel(): void;
  addListener(event: "onProgress", listener: (event: { runId: string; done: number }) => void): { remove(): void };
}

export class VisionUnavailable extends Error {}

export const UNAVAILABLE_MESSAGE =
  "The face detector and the person model aren't part of this build of the app (Expo Go, or a build without modules/vision): install the app's own build";

// The run was stopped (its signal aborted).
export class VisionStopped extends Error {
  constructor() {
    super("Stopped");
    this.name = "AbortError";
  }
}

let runs = 0;

export function newRunId(kind: string): string {
  runs += 1;
  return `${kind}-${Date.now().toString(36)}-${runs}`;
}

// What a run's ffmpegs and its native work came to: each ffmpeg's result (or what it threw), and the
// work's value (or what it threw).
export interface Ran<T> {
  ffmpegs: ({ result: FfmpegResult } | { error: unknown })[];
  work: { value: T } | { error: unknown };
}

// Run `work` (the module's, over the run's pipes) beside the ffmpegs `commands` (each on its pipe, by
// index into `pipes`), in a run of `native` whose pipes are in `pipeDir`. `progress` is told the
// module's count. Every ffmpeg is told to stop once the work fails or `signal` aborts, and the work
// once `signal` aborts; `stopEarly(value)` says, once the work is done, which ffmpegs (by index) are
// stopped then (a decoder whose frames are no longer needed). Each pipe is said to have ended once
// its ffmpeg has, so that the module stops waiting on it. Settles once all of them have.
export async function runOnPipes<T>(
  native: VisionNative,
  runner: FfmpegRunner,
  kind: string,
  pipeDir: string,
  pipeNames: string[],
  commands: (pipes: string[]) => { args: string[]; pipe: number }[],
  work: (runId: string, pipes: string[]) => Promise<T>,
  options: { progress?: (done: number) => void; signal?: AbortSignal; stopAfter?: number[] } = {},
): Promise<Ran<T>> {
  const runId = newRunId(kind);
  const pipes = pipeNames.map((name) => joinPath(pipeDir, `${runId}.${name}`));
  native.makeRun(runId, pipes);
  const { progress, signal, stopAfter = [] } = options;
  const subscription = progress
    ? native.addListener("onProgress", (event) => {
        if (event.runId === runId) progress(event.done);
      })
    : null;
  const ran = commands(pipes);
  const stops = ran.map(() => new AbortController());
  const stopAll = () => stops.forEach((stop) => stop.abort());
  const cancel = () => {
    native.cancel(runId);
    stopAll();
  };
  signal?.addEventListener("abort", cancel);
  try {
    if (signal?.aborted) cancel();
    const working = work(runId, pipes).then(
      (value) => {
        for (const index of stopAfter) stops[index].abort();
        return { value };
      },
      (error: unknown) => {
        stopAll();
        return { error };
      },
    );
    const running = ran.map(({ args, pipe }, i) =>
      runner.ffmpeg(args, { signal: stops[i].signal }).then(
        (result) => ({ result }),
        (error: unknown) => {
          // One that couldn't run stops the others: the work can't finish without it.
          cancel();
          return { error };
        },
      ).finally(() => native.ended(runId, pipes[pipe])),
    );
    const [work_, ...ffmpegs] = await Promise.all([working, ...running]);
    return { ffmpegs, work: work_ };
  } finally {
    signal?.removeEventListener("abort", cancel);
    subscription?.remove();
    native.releaseRun(runId);
  }
}
