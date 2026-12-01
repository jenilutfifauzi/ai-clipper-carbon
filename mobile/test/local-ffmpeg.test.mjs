import assert from "node:assert/strict";
import test from "node:test";

import {
  CANCELLED,
  enabledLibraries,
  FfmpegUnavailable,
  filePath,
  firstLines,
  listed,
  nativeFfmpegRunner,
} from "../src/local/native/ffmpegRunner.ts";

// A stand-in for modules/ffmpeg-runner: runs end when the test says so.
function fakeNative() {
  const listeners = new Set();
  const runs = new Map();
  const cancelled = [];
  return {
    runs,
    cancelled,
    listeners,
    ffmpegAsync(runId, args) {
      return new Promise((resolve) => runs.set(runId, { args, resolve }));
    },
    cancel(runId) {
      cancelled.push(runId);
      runs.get(runId)?.resolve({ code: 255, log: "Exiting normally, received signal 2." });
    },
    async ffprobeAsync(args) {
      return { code: 0, output: `{"args":${JSON.stringify(args)}}`, log: "" };
    },
    addListener(_event, listener) {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
    emit(event) {
      for (const listener of listeners) listener(event);
    },
  };
}

const noFonts = async () => "/fonts";

test("a run's progress is its own, and its listener goes when it ends", async () => {
  const native = fakeNative();
  const runner = nativeFfmpegRunner(native, noFonts);
  const seen = [];
  const done = runner.ffmpeg(["-i", "in.mp4", "out.mp4"], { onProgress: (progress) => seen.push(progress) });
  const [runId] = native.runs.keys();
  assert.deepEqual(native.runs.get(runId).args, ["-i", "in.mp4", "out.mp4"]);
  native.emit({ runId: "someone-else", seconds: 9, speed: 9 });
  native.emit({ runId, seconds: 1.5, speed: 2 });
  native.runs.get(runId).resolve({ code: 0, log: "done" });
  assert.deepEqual(await done, { code: 0, log: "done" });
  assert.deepEqual(seen, [{ seconds: 1.5, speed: 2 }]);
  assert.equal(native.listeners.size, 0);
});

test("aborting cancels the run, which ends with 255", async () => {
  const native = fakeNative();
  const runner = nativeFfmpegRunner(native, noFonts);
  const controller = new AbortController();
  const done = runner.ffmpeg(["-i", "a"], { signal: controller.signal });
  const [runId] = native.runs.keys();
  controller.abort();
  assert.equal((await done).code, CANCELLED);
  assert.deepEqual(native.cancelled, [runId]);
});

test("a run aborted before it starts never reaches ffmpeg", async () => {
  const native = fakeNative();
  const runner = nativeFfmpegRunner(native, noFonts);
  const controller = new AbortController();
  controller.abort();
  assert.equal((await runner.ffmpeg(["-i", "a"], { signal: controller.signal })).code, CANCELLED);
  assert.equal(native.runs.size, 0);
});

test("runs at once get ids of their own", async () => {
  const native = fakeNative();
  const runner = nativeFfmpegRunner(native, noFonts);
  runner.ffmpeg(["a"]);
  runner.ffmpeg(["b"]);
  assert.equal(native.runs.size, 2);
});

test("without the native module every call says so", async () => {
  const runner = nativeFfmpegRunner(null, noFonts);
  await assert.rejects(runner.ffmpeg(["-version"]), FfmpegUnavailable);
  await assert.rejects(runner.ffprobe(["-version"]), FfmpegUnavailable);
  await assert.rejects(runner.fontsDir(), FfmpegUnavailable);
});

test("the fonts directory is made once, and again after a failure", async () => {
  let made = 0;
  let fail = true;
  const runner = nativeFfmpegRunner(fakeNative(), async () => {
    made += 1;
    if (fail) throw new Error("no room");
    return "/data/fonts";
  });
  await assert.rejects(runner.fontsDir(), /no room/);
  fail = false;
  assert.equal(await runner.fontsDir(), "/data/fonts");
  assert.equal(await runner.fontsDir(), "/data/fonts");
  assert.equal(made, 2);
});

test("a file:// URI is the path ffmpeg reads", () => {
  assert.equal(filePath("file:///data/user/0/app/files/My%20Clip.mp4"), "/data/user/0/app/files/My Clip.mp4");
  assert.equal(filePath("/data/a.mp4"), "/data/a.mp4");
});

const BUILDCONF = `configuration:
    --enable-libfontconfig
    --enable-libfreetype
    --enable-libass
    --enable-libx264
    --enable-libx265
    --enable-libzimg
    --enable-gpl`;

test("the self-check reads the libraries from -buildconf", () => {
  assert.deepEqual(enabledLibraries(BUILDCONF, ["libass", "libx264", "libx26", "libharfbuzz"]), {
    libass: true,
    libx264: true,
    libx26: false,
    libharfbuzz: false,
  });
});

const FILTERS = `Filters:
  T.. = Timeline support
  ... = Slice threading
 ... ass               V->V       Render ASS subtitles onto input video using the libass library.
 TSC overlay           VV->V      Overlay a video source on top of the input.
 ... subtitles         V->V       Render text subtitles onto input video using the libass library.`;

const ENCODERS = `Encoders:
 V..... = Video
 V....D libx264              libx264 H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10 (codec h264)
 A....D aac                  AAC (Advanced Audio Coding)`;

test("the self-check finds filters and encoders in their listings", () => {
  assert.deepEqual(listed(FILTERS, ["ass", "subtitles", "overlay", "drawtext"]), {
    ass: true,
    subtitles: true,
    overlay: true,
    drawtext: false,
  });
  assert.deepEqual(listed(ENCODERS, ["libx264", "aac", "libx265"]), { libx264: true, aac: true, libx265: false });
});

test("firstLines skips blank lines", () => {
  assert.deepEqual(firstLines("\nffmpeg version 8.1\n\nbuilt with clang\nconfiguration: …\n", 2), [
    "ffmpeg version 8.1",
    "built with clang",
  ]);
});
