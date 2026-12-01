// The phone's Face Detector and Mattes (src/local/vision) against the backend's own, from
// test/fixtures/vision.json (make_vision_fixture.py): detect_faces's command, timestamps, progress and
// faces from fixed detections; a Matte's size, frames, rate and commands. Then the pipe plumbing
// (vision/native.ts) with a stand-in for modules/vision over real named pipes and this machine's
// ffmpeg, as FFmpegKit runs the same commands on the phone.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, constants, createReadStream, createWriteStream, openSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { provideFfmpeg } from "../src/local/native/ffmpeg.ts";
import { provideRenderIo } from "../src/local/render/io.ts";
import { pyRound } from "../src/local/render/py.ts";
import { detectFacesWith, faceCommand, facesOf, facesProgress } from "../src/local/vision/faces.ts";
import { matted, MatteRunner, Mattes, matteReads, matteWanted, piecesAndCopy, previewMattes, rateText } from "../src/local/vision/mattes.ts";
import { VisionStopped } from "../src/local/vision/native.ts";
import { hasFfmpeg, nodeFfmpeg } from "./helpers/nodeFfmpeg.mjs";
import { nodeIo } from "./helpers/nodeIo.mjs";

provideRenderIo(nodeIo);
// A reversed copy is reversed by render/retimed.ts, which runs the app's ffmpeg.
provideFfmpeg(nodeFfmpeg);

const fixture = JSON.parse(readFileSync(new URL("./fixtures/vision.json", import.meta.url)));
const PIPE = "/pipes/run.rgb";

test("faces are found, timed, scaled, clamped and rounded as detect_faces does", () => {
  for (const found of fixture.faces) {
    const { options } = found;
    const command = faceCommand("/v/source.mp4", options, PIPE);
    assert.deepEqual(command.slice(0, -2), found.command.slice(0, -1));
    assert.deepEqual(command.slice(-2), ["-y", PIPE]);
    assert.deepEqual(facesOf(found.detections, options), found.frames);
    // The timestamps modules/vision gives MediaPipe (Faces.kt's frameAt): round(round(i × step, 3) × 1000).
    assert.deepEqual(found.detections.map((_, i) => pyRound(pyRound(i * options.stepSecs, 3) * 1000)), found.timestamps);
    assert.deepEqual(found.detections.map((_, i) => facesProgress(i + 1, options)), found.progress);
  }
});

test("a Matte's size, frames, rate and commands are the backend's", () => {
  for (const [rate, text] of fixture.rates) assert.equal(rateText(rate), text, String(rate));
  for (const piece of fixture.pieces) {
    const mattes = new Mattes("/m/mattes", "/v/source.mp4", piece.frame, piece.duration);
    assert.deepEqual(mattes.size(), piece.size);
    assert.deepEqual(mattes.frames(piece.piece), piece.frames);
    assert.deepEqual(mattes.decodeCommand(piece.piece, PIPE), [...piece.decode, PIPE]);
    const encode = mattes.encodeCommand(PIPE, "/m/part.mp4");
    assert.deepEqual(encode.slice(0, -1), piece.encode.map((arg) => (arg === "pipe:0" ? PIPE : arg)));
  }
  for (const still of fixture.stills) {
    const mattes = new Mattes("/m/x.mattes", "/v/picture.png", [...still.frame, 0], 0, true);
    assert.deepEqual(mattes.size(), still.size);
    const [decode, encode] = mattes.stillCommands("/t/picture.rgb", "/t/alpha.gray", "/m/part.png");
    assert.deepEqual(decode, [...still.decode, "/t/picture.rgb"]);
    assert.deepEqual(encode, [...still.encode.map((arg) => (arg === "pipe:0" ? "/t/alpha.gray" : arg)), "/m/part.png"]);
  }
  const wanted = new Mattes("/m", "/v.mp4", [1920, 1080, 30.0], 95.3);
  for (const [[start, end, reverse, hold], parts] of fixture.pieces_and_copy) {
    const made = piecesAndCopy(wanted, start, end, reverse, hold).map((p) => (typeof p === "number" ? p : [p.start, p.end]));
    assert.deepEqual(made, parts);
  }
  assert.equal(new Mattes("/m", "/v.mp4", [1920, 1080, 30.0], 95.3).piecePath("person", "rvm-mnv3-2", 20), "/m/person-rvm-mnv3-2-20.mp4");
  assert.equal(new Mattes("/m", "/p.png", [10, 10, 0], 0, true).piecePath("person", "rvm-mnv3-2", 0), "/m/person-rvm-mnv3-2.png");
});

test("matte_wanted reads each cut-out item's pieces, its Overlays' of their items", () => {
  const source = new Mattes("/j/mattes", "/j/source.mp4", [1920, 1080, 30.0], 95.3);
  const video = new Mattes("/media/v.mattes", "/media/v.mp4", [1280, 720, 25.0], 30.0);
  const image = new Mattes("/media/i.mattes", "/media/i.png", [500, 500, 0], 0, true);
  const media = (id) => ({ v: video, i: image })[id] ?? null;
  const removal = { subject: "person", feather: 4 };
  const wanted = matteWanted(
    [
      { id: "s1", start: 3.2, end: 25.0, background_removal: removal },
      { id: "s2", start: 1, end: 2 },
      { id: "s3", start: 5, end: 12, media: "v", reverse: true, background_removal: removal },
    ],
    [
      { id: "o1", media: "i", offset: 0, secs: 4, background_removal: removal },
      { id: "o2", media: "v", offset: 2, secs: 3, speed: 2, background_removal: removal },
      { id: "o3", media: "gone", offset: 0, secs: 1, background_removal: removal },
    ],
    source,
    media,
  );
  const summary = Object.fromEntries([...wanted].map(([id, parts]) => [id, parts.map(([m, s, p]) => [m.folder, s, p])]));
  assert.deepEqual(summary, {
    s1: [["/j/mattes", "person", 0], ["/j/mattes", "person", 10], ["/j/mattes", "person", 20]],
    s3: [["/media/v.mattes", "person", 0], ["/media/v.mattes", "person", 10], ["/media/v.mattes", "person", { start: 5, end: 12 }]],
    o1: [["/media/i.mattes", "person", 0]],
    o2: [["/media/v.mattes", "person", 0]],
  });
});

test("a plan's cut-out pictures read their Mattes as matte_reads, matted and preview_mattes say", async () => {
  const source = new Mattes("/j/job1/mattes", "/j/job1/source.mp4", [1920, 1080, 30.0], 120.0);
  const items = {
    ["a".repeat(32)]: new Mattes("/media/a.mattes", "/media/a.mp4", [1280, 720, 25.0], 40.0),
    ["b".repeat(32)]: new Mattes("/media/b.mattes", "/media/b.png", [800, 800, 0], 0.0, true),
  };
  const media = (id) => items[id] ?? null;
  // The fixture's runner: every piece "made" at once, its progress told at half and whole.
  const runner = {
    version: "rvm-mnv3-2",
    async make(wanted, progress = () => {}) {
      progress(0.5);
      progress(1.0);
      return Promise.all(wanted.map(([m, s, p]) => m.path(s, this.version, p)));
    },
  };
  for (const found of fixture.plans) {
    const reads = matteReads(found.plan, source, media).map(({ kind, place, mattes, parts }) => [
      kind, place, mattes.folder, parts.map((p) => (typeof p === "number" ? p : [p.start, p.end])),
    ]);
    assert.deepEqual(reads, found.reads, found.name);
    const progress = [];
    const read = await matted(found.plan, source, runner, (done) => progress.push(done), media);
    assert.deepEqual(
      { segments: read.segments.map((item) => item.matte ?? null), overlays: read.overlays.map((item) => item.matte ?? null), behind: read.behind.map((item) => item.matte ?? null) },
      found.matted,
      found.name,
    );
    assert.deepEqual(progress, found.progress, found.name);
    assert.deepEqual(await previewMattes(found.plan, "job1", "rvm-mnv3-2", source, media), { mattes: found.mattes, matte_copies: found.matte_copies }, found.name);
  }
  // Without a runner (or the model), the item is named with the cause, as on the server.
  const failing = { version: "rvm-mnv3-2", make: async () => { throw new Error("the person model isn't downloaded"); } };
  await assert.rejects(matted(fixture.plans[0].plan, source, failing, () => {}, media), /^Error: Segment s7's background couldn't be removed: the person model isn't downloaded$/);
  await assert.rejects(matted(fixture.plans[0].plan, source, null, () => {}, media), /Segment s7's background couldn't be removed: the person model isn't offered here/);
});

// ---- The pipes, over this machine's ffmpeg ----

// A stand-in for modules/vision over real named pipes: faces "found" by counting frames, alphas made
// from each frame's red channel.
function pipeNative({ facesPerFrame = [] } = {}) {
  const runs = new Map();
  const listeners = new Set();
  const log = [];
  const emit = (event) => listeners.forEach((listener) => listener(event));
  const frames = (pipe, size, onFrame) =>
    new Promise((resolve, reject) => {
      let pending = Buffer.alloc(0);
      const stream = createReadStream(pipe);
      stream.on("data", (chunk) => {
        pending = Buffer.concat([pending, chunk]);
        while (pending.length >= size) {
          onFrame(pending.subarray(0, size));
          pending = pending.subarray(size);
        }
      });
      stream.on("end", resolve);
      stream.on("error", reject);
    });
  return {
    log,
    runs,
    makeRun(runId, pipes) {
      for (const pipe of pipes) assert.equal(spawnSync("mkfifo", [pipe]).status, 0);
      runs.set(runId, { pipes, ended: [], cancelled: false });
      log.push(["makeRun", pipes.length]);
    },
    ended(runId, pipe) {
      runs.get(runId).ended.push(pipe);
      // As modules/vision's pipes end once their ffmpeg has: a reader still waiting for a writer (an
      // ffmpeg that failed before opening its output) is let go.
      try {
        closeSync(openSync(pipe, constants.O_WRONLY | constants.O_NONBLOCK));
      } catch {
        // ENXIO: nobody waits on it.
      }
    },
    cancel(runId) {
      runs.get(runId).cancelled = true;
    },
    releaseRun(runId) {
      for (const pipe of runs.get(runId).pipes) spawnSync("rm", ["-f", pipe]);
      log.push(["releaseRun"]);
    },
    async detectFacesAsync(runId, pipe, options) {
      const found = [];
      await frames(pipe, options.width * options.height * 3, () => {
        found.push(facesPerFrame[found.length] ?? []);
        emit({ runId, done: found.length });
      });
      return found;
    },
    async matteAsync(runId, model, input, output, options) {
      const out = createWriteStream(output);
      const size = options.width * options.height;
      let read = 0;
      let written = 0;
      let last = Buffer.alloc(size);
      await frames(input, size * 3, (frame) => {
        if (written >= options.count) return;
        const alpha = Buffer.alloc(size);
        for (let i = 0; i < size; i++) alpha[i] = frame[i * 3];
        last = alpha;
        read += 1;
        if (read > options.warm) {
          out.write(alpha);
          written += 1;
        }
      });
      for (let i = written; i < options.count; i++) out.write(last);
      await new Promise((resolve) => out.end(resolve));
      return { read, written };
    },
    addListener(_event, listener) {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    },
  };
}

const probeFrames = (file) =>
  Number(
    spawnSync("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", file], {
      encoding: "utf8",
    }).stdout.trim(),
  );

test("faces are read from a pipe ffmpeg writes, as from its stdout", { skip: !hasFfmpeg }, async () => {
  const folder = await mkdtemp(join(tmpdir(), "vision-"));
  try {
    const video = join(folder, "source.mp4");
    spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=406x720:rate=25:duration=4", "-pix_fmt", "yuv420p", video]);
    const { options, detections, frames } = fixture.faces[2];
    const native = pipeNative({ facesPerFrame: detections });
    const progress = [];
    const found = await detectFacesWith(native, nodeFfmpeg, folder, video, options, (done) => progress.push(done));
    // As many frames as the server's ffmpeg writes to its stdout.
    const expected = spawnSync("ffmpeg", [...faceCommand(video, options, "x").slice(0, -2), "pipe:1"], { maxBuffer: 1 << 30 }).stdout.length / (options.width * options.height * 3);
    assert.equal(found.length, expected);
    assert.deepEqual(found, frames.slice(0, expected));
    assert.equal(progress.at(-1), facesProgress(expected, options));
    assert.deepEqual(native.log, [["makeRun", 1], ["releaseRun"]]);
    assert.equal([...native.runs.values()][0].ended.length, 1);

    // A failing ffmpeg (a file that isn't there) fails the analysis as the server's does.
    await assert.rejects(detectFacesWith(pipeNative(), nodeFfmpeg, folder, join(folder, "missing.mp4"), options), /^Error: ffmpeg couldn't analyse the Clip: .*missing\.mp4/);

    // A stop stops both.
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(detectFacesWith(pipeNative(), nodeFfmpeg, folder, video, options, undefined, controller.signal), VisionStopped);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("a Matte piece is decoded, matted and encoded through pipes, and remembered", { skip: !hasFfmpeg }, async () => {
  const folder = await mkdtemp(join(tmpdir(), "vision-"));
  try {
    const video = join(folder, "source.mp4");
    spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=25:duration=13.5", "-pix_fmt", "yuv420p", video]);
    const mattes = new Mattes(join(folder, "mattes"), video, [320, 180, 25.0], 13.5);
    const native = pipeNative();
    let installed = true;
    const runner = new MatteRunner(() => installed, () => ({ native, ffmpeg: nodeFfmpeg, pipeDir: folder, model: "/models/rvm.onnx" }));
    const wanted = [[mattes, "person", 0], [mattes, "person", 10]];
    assert.deepEqual(await runner.status(wanted), { state: "missing", progress: 0, error: null });
    const done = [];
    const made = await runner.make(wanted, (d) => done.push(d));
    assert.deepEqual(made, [join(folder, "mattes", "person-rvm-mnv3-2-0.mp4"), join(folder, "mattes", "person-rvm-mnv3-2-10.mp4")]);
    // One Matte frame per frame of the item: the last piece cut where the item ends.
    assert.equal(probeFrames(made[0]), mattes.frames(0)[0]);
    assert.equal(probeFrames(made[1]), mattes.frames(10)[0]);
    assert.equal(done.at(-1), 1);
    assert.deepEqual(await runner.status(wanted), { state: "ready", progress: 1, error: null });

    // A reversed copy is made from its pieces.
    const reversed = { start: 2, end: 12 };
    const [copy] = await runner.make([[mattes, "person", reversed]]);
    assert.match(copy, /person-rvm-mnv3-2\/reversed-full-2000-12000\.mp4$/);
    assert.equal(probeFrames(copy), 250);

    // A piece that can't be made is remembered, until a Retry.
    const broken = new Mattes(join(folder, "broken"), join(folder, "missing.mp4"), [320, 180, 25.0], 13.5);
    await assert.rejects(runner.make([[broken, "person", 0]]), /ffmpeg couldn't read missing\.mp4 at 0 s/);
    const failed = await runner.status([[broken, "person", 0]]);
    assert.equal(failed.state, "failed");
    await writeFile(join(folder, "missing.mp4"), "");
    await runner.retry([[broken, "person", 0]]);
    assert.equal((await runner.status([[broken, "person", 0]])).state, "making");
    // Made again in the background (and failing again: the file is empty).
    let again;
    for (let i = 0; i < 200 && (again = await runner.status([[broken, "person", 0]])).state === "making"; i++) await new Promise((r) => setTimeout(r, 50));
    assert.equal(again.state, "failed");
    assert.match(again.error, /ffmpeg couldn't read missing\.mp4 at 0 s/);

    installed = false;
    assert.deepEqual(await runner.status([[mattes, "person", 20]]), { state: "waiting", progress: 0, error: null });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test("a reversed copy joins its pieces' frames as the server's raw pipe does", { skip: !hasFfmpeg }, async () => {
  const folder = await mkdtemp(join(tmpdir(), "vision-"));
  try {
    const video = join(folder, "source.mp4");
    spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=30000/1001:duration=21", "-f", "lavfi", "-i", "sine=duration=21", "-pix_fmt", "yuv420p", "-shortest", video]);
    const fps = 30000 / 1001;
    const mattes = new Mattes(join(folder, "mattes"), video, [320, 180, fps], 21);
    const native = pipeNative();
    const runner = new MatteRunner(() => true, () => ({ native, ffmpeg: nodeFfmpeg, pipeDir: folder, model: "/m" }));
    const pieces = await runner.make([[mattes, "person", 0], [mattes, "person", 10], [mattes, "person", 20]]);
    const listing = join(folder, "list.txt");
    await writeFile(listing, pieces.map((p) => `file '${p}'\n`).join(""));
    const joined = join(folder, "joined.mkv");
    assert.equal(spawnSync("ffmpeg", mattes.joinCommand([0, 10, 20], listing, joined)).status, 0);
    // The server's: each piece decoded to yuv420p, one after another into one rawvideo stream.
    const raw = Buffer.concat(pieces.map((p) => spawnSync("ffmpeg", ["-v", "error", "-i", p, "-f", "rawvideo", "-pix_fmt", "yuv420p", "pipe:1"], { maxBuffer: 1 << 30 }).stdout));
    const ours = spawnSync("ffmpeg", ["-v", "error", "-i", joined, "-map", "0:v:0", "-f", "rawvideo", "-pix_fmt", "yuv420p", "pipe:1"], { maxBuffer: 1 << 30 }).stdout;
    assert.equal(ours.length, raw.length);
    assert.ok(ours.equals(raw));
    const times = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "packet=pts_time", "-of", "csv=p=0", joined], { encoding: "utf8" })
      .stdout.trim().split("\n").map(Number);
    times.forEach((time, i) => assert.ok(Math.abs(time - i / fps) < 0.0011, `frame ${i} at ${time}`));
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
