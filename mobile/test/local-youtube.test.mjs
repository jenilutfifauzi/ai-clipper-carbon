import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { nativeYtDlp } from "../src/local/native/ytdlp.ts";
import {
  captionTrack,
  DOWNLOAD_HINT,
  downloadError,
  downloadedFiles,
  DownloadProgress,
  finishOf,
  fixupM3u8Args,
  mergeArgs,
  OutputReader,
  parseJson3,
  remuxArgs,
  withHint,
  ytDlpArgs,
} from "../src/local/stores/youtube.ts";

// Made by test/fixtures/make_youtube_fixture.py from the backend's own code and yt-dlp's.
const fixture = JSON.parse(readFileSync(new URL("./fixtures/youtube.json", import.meta.url), "utf8"));

test("the phone's yt-dlp arguments are the ones the fixture parsed with yt-dlp", () => {
  for (const { case: options, args } of fixture.options) assert.deepEqual(ytDlpArgs(options), args);
});

test("yt-dlp reads the phone's arguments as the backend's options", () => {
  for (const { case: options, backend, phone, backend_outtmpl, phone_outtmpl, phone_own } of fixture.options) {
    assert.deepEqual(phone, backend, JSON.stringify(options));
    assert.equal(phone_outtmpl, backend_outtmpl);
    // Merged without yt-dlp's ffmpeg (a warning, not an abort), printing what the phone reads.
    assert.equal(phone_own.ignoreerrors, "only_download");
    assert.equal(phone_own.quiet, false);
    assert.equal(phone_own.noprogress, false);
    assert.equal(phone_own.simulate, false);
  }
  // The backend remuxes to mp4 with yt-dlp's ffmpeg; the phone does it with FFmpegKit (remuxArgs).
  assert.deepEqual(fixture.options[0].backend_postprocessors, [{ key: "FFmpegVideoRemuxer", preferedformat: "mp4" }]);
});

test("the plan and the progress are read from the lines yt-dlp prints", () => {
  const reports = [];
  const reader = new OutputReader(new DownloadProgress((done) => reports.push(done)));
  reader.line("[youtube] dQw4w9WgXcQ: Downloading webpage");
  reader.line(fixture.progress_lines[0]); // the caption track: before the plan, not counted
  assert.deepEqual(reports, []);
  for (const line of fixture.printed.merge) reader.line(`${line}\n`);
  assert.equal(reader.plan.merge, true);
  assert.deepEqual(reader.plan.formats.map((format) => format.format_id), ["137", "140"]);
  assert.deepEqual(downloadedFiles(reader.plan), ["source.f137.mp4", "source.f140.m4a"]);
  for (const line of fixture.progress_lines.slice(1)) reader.line(line);
  const merge = fixture.progress_runs.find((run) => run.name === "merge");
  assert.deepEqual(reports, merge.reports);

  const single = new OutputReader(new DownloadProgress(() => undefined));
  for (const line of fixture.printed.single) single.line(line);
  assert.deepEqual(single.plan, { formats: [JSON.parse(fixture.printed.single[0].slice("ytdlp-format ".length))], merge: false });
  assert.deepEqual(downloadedFiles(single.plan), ["source.mp4"]);
  assert.deepEqual(finishOf(single.plan), { kind: "none" });
  const webm = new OutputReader(new DownloadProgress(() => undefined));
  for (const line of fixture.printed.single_webm_no_size) webm.line(line);
  assert.deepEqual(downloadedFiles(webm.plan), ["source.webm"]);
  assert.deepEqual(finishOf(webm.plan), { kind: "remux" });
});

test("DownloadProgress reports as the backend's", () => {
  const plans = {
    merge: { formats: JSON.parse(fixture.printed.merge[1].slice("ytdlp-formats ".length)), merge: true },
    single: { formats: [JSON.parse(fixture.printed.single[0].slice("ytdlp-format ".length))], merge: false },
    unknown_sizes: { formats: [JSON.parse(fixture.printed.single_webm_no_size[0].slice("ytdlp-format ".length))], merge: false },
  };
  for (const run of fixture.progress_runs) {
    const reports = [];
    const progress = new DownloadProgress((done) => reports.push(done));
    progress.hook(fixture.statuses[0]);
    assert.deepEqual(reports, run.before);
    progress.plan(plans[run.name]);
    for (const status of fixture.statuses.slice(1)) progress.hook(status);
    assert.deepEqual(reports, run.reports, run.name);
  }
});

test("the formats become source.mp4 with yt-dlp's own ffmpeg arguments", () => {
  for (const name of ["video_audio", "muxed_hls_and_audio"]) {
    const { formats, args } = fixture.commands[`merge_${name}`];
    const plan = { formats, merge: true };
    assert.deepEqual(finishOf(plan), { kind: "merge" });
    assert.deepEqual(mergeArgs("/j", plan, "/j/source.temp.mp4"), args, name);
  }
  assert.deepEqual(remuxArgs("/j/source.webm", "/j/source.mp4"), fixture.commands.remux_webm.args);
  const hls = (acodec) => ({ format_id: "96", ext: "mp4", protocol: "m3u8_native", acodec, vcodec: "avc1" });
  assert.deepEqual(finishOf({ formats: [hls("mp4a.40.2")], merge: false }), { kind: "fixup" });
  assert.deepEqual(fixupM3u8Args("/j/source.mp4", hls("mp4a.40.2"), "/j/source.temp.mp4"), fixture.commands.fixup_m3u8_aac.args);
  assert.deepEqual(fixupM3u8Args("/j/source.mp4", hls("opus"), "/j/source.temp.mp4"), fixture.commands.fixup_m3u8_opus.args);
});

test("the caption track and its Transcript are the backend's", () => {
  for (const [files, track] of Object.entries(fixture.tracks)) {
    const names = new Set(files ? files.split(",") : []);
    assert.equal(captionTrack((name) => names.has(name), "id"), track, files);
  }
  assert.deepEqual(parseJson3(fixture.json3, "id"), fixture.transcript);
});

test("a failed download says yt-dlp's error, then the hint", () => {
  const stderr = [
    "WARNING: [youtube] dQw4w9WgXcQ: Some formats may be missing",
    "ERROR: [youtube] dQw4w9WgXcQ: Sign in to confirm you're not a bot. Use --cookies-from-browser or --cookies for the authentication.",
    "  See https://github.com/yt-dlp/yt-dlp/wiki/FAQ for how to pass cookies.",
    "WARNING: later",
    "ERROR: second",
    "",
  ].join("\n");
  const error = downloadError(stderr, 1);
  assert.equal(
    error,
    "ERROR: [youtube] dQw4w9WgXcQ: Sign in to confirm you're not a bot. Use --cookies-from-browser or --cookies for the authentication.\n" +
      "  See https://github.com/yt-dlp/yt-dlp/wiki/FAQ for how to pass cookies.",
  );
  assert.equal(downloadError("Traceback …\nOSError: boom\n", 1), "OSError: boom");
  assert.equal(downloadError("", 2), "yt-dlp ended with exit code 2");
  // pipeline.py: f"{error.rstrip('. ')}. {DOWNLOAD_HINT}", the hint pointing at Pengaturan.
  assert.equal(withHint("ERROR: Video unavailable. . "), `ERROR: Video unavailable. ${DOWNLOAD_HINT}`);
  // ffmpeg that can't run on the phone isn't something a newer yt-dlp fixes.
  assert.equal(withHint("ffmpeg can't run on this phone: its Android is 32-bit (armeabi-v7a)"), "ffmpeg can't run on this phone: its Android is 32-bit (armeabi-v7a).");
  assert.equal(withHint("ffmpeg couldn't be started on this phone (armeabi-v7a): no such file"), "ffmpeg couldn't be started on this phone (armeabi-v7a): no such file.");
  assert.equal(withHint("ffmpeg couldn't be loaded on this phone (arm64-v8a): boom."), "ffmpeg couldn't be loaded on this phone (arm64-v8a): boom.");
  assert.equal(DOWNLOAD_HINT.replace("update yt-dlp in Pengaturan", "run `make update-ytdlp`"), fixture.download_hint);
});

test("a run's lines and cancel go by its own id", async () => {
  const listeners = new Set();
  const cancelled = [];
  let finish;
  const native = {
    downloadAsync: (runId) =>
      new Promise((resolve) => {
        for (const listener of listeners) {
          listener({ runId: "other", line: "not mine" });
          listener({ runId, line: "mine" });
        }
        finish = (result) => resolve(result);
      }),
    cancel: (runId) => {
      cancelled.push(runId);
      finish({ code: -1, cancelled: true, error: "" });
    },
    versionAsync: async () => ({ version: "2025.11.12", updated: null }),
    updateAsync: async () => "DONE",
    addListener: (_event, listener) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
  };
  const ytDlp = nativeYtDlp(native);
  const lines = [];
  const controller = new AbortController();
  const running = ytDlp.run("https://youtu.be/x", ["--"], (line) => lines.push(line), controller.signal);
  await new Promise((resolve) => setTimeout(resolve, 0));
  controller.abort();
  assert.deepEqual(await running, { code: -1, cancelled: true, error: "" });
  assert.deepEqual(lines, ["mine"]);
  assert.equal(cancelled.length, 1);
  assert.equal(listeners.size, 0);
  await assert.rejects(nativeYtDlp(null).version(), /isn't part of this build/);
});
