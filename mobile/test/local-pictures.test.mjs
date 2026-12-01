// The phone's port of picture layers' pictures, Filmstrips and Peaks, the preview proxy and Retimed
// copies (src/local/render/layerPictures.ts, derived.ts, preview.ts, retimed.ts) against the backend's
// own, from test/fixtures/pictures.json (make_pictures_fixture.py): the same scripts, names and
// commands, and the same RGBA pixels rasterised with this machine's ffmpeg.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import test from "node:test";

import { provideFfmpeg } from "../src/local/native/ffmpeg.ts";
import { chunkStarts, foldPeaks, framesIn, stripOutputs } from "../src/local/render/derived.ts";
import { metricsOf, setFaces } from "../src/local/render/fonts.ts";
import { provideRenderIo } from "../src/local/render/io.ts";
import { figureDrawing, layoutScript, lineDrawing, rasterised } from "../src/local/render/layerPictures.ts";
import { pictureLayoutName, pictureLayoutRaster } from "../src/local/render/plannerText.ts";
import { PREVIEW_TUNING } from "../src/local/render/config.ts";
import { proxyCommand } from "../src/local/render/preview.ts";
import { sha256Hex } from "../src/local/render/py.ts";
import { hasFfmpeg, nodeFfmpeg } from "./helpers/nodeFfmpeg.mjs";
import { nodeIo } from "./helpers/nodeIo.mjs";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/pictures.json", import.meta.url)));
provideRenderIo(nodeIo);
provideFfmpeg(nodeFfmpeg);
// The fixture names the backend's font files; the app ships the same files (assets/backend/fonts).
const shipped = (path) => new URL(`../assets/backend/fonts/${basename(path)}`, import.meta.url).pathname;
setFaces(
  Object.entries(fixture.faces).map(([id, face]) => ({
    id,
    path: shipped(face.path),
    sha256: face.sha256,
    family: face.family,
    metrics: metricsOf(new Uint8Array(readFileSync(shipped(face.path)))),
  })),
);

test("a picture layer's script, name and raster size are the backend's", () => {
  for (const picture of fixture.pictures) {
    assert.equal(layoutScript(picture.layout), picture.script, picture.name);
    assert.equal(pictureLayoutName(picture.layout), picture.name);
    assert.deepEqual(pictureLayoutRaster(picture.layout), picture.raster);
  }
});

test("a picture layer's pixels are the backend's, matted from the same ffmpeg", { skip: !hasFfmpeg }, async () => {
  for (const picture of fixture.pictures) {
    const pixels = await rasterised(picture.layout);
    assert.equal(sha256Hex(pixels), picture.pixels, `${picture.kind} ${picture.name}`);
  }
});

test("a Shape's figure at each inset is the backend's drawing", () => {
  for (const figure of fixture.figures) {
    const drawing = figure.inset === null ? lineDrawing(figure.style) : figureDrawing(figure.style, figure.inset);
    assert.equal(drawing, figure.drawing, `${figure.style.kind} inset ${figure.inset}`);
  }
});

test("Peaks fold as derived.fold_peaks folds them", () => {
  const pcm = Uint8Array.from(Buffer.from(fixture.peaks.pcm, "hex"));
  assert.equal(Buffer.from(foldPeaks(pcm)).toString("hex"), fixture.peaks.folded);
});

test("Filmstrip chunks and their one-decode outputs are the backend's", async () => {
  for (const [start, duration, frames] of fixture.commands.frames_in) assert.equal(framesIn(start, duration), frames);
  for (const [duration, starts] of fixture.commands.chunk_starts) assert.deepEqual(chunkStarts(duration), starts);
  const strips = await stripOutputs("0:v:0", 75.2, "/tmp/claude-strips-test");
  assert.equal(strips.graph, fixture.commands.strip_outputs.graph);
  const args = strips.args.map((arg) => (arg.startsWith("/") ? arg.slice(arg.lastIndexOf("/") + 1).split(".")[1] : arg));
  assert.deepEqual(args, fixture.commands.strip_outputs.args);
});

test("the preview proxy's command is the backend's", () => {
  const metadata = { duration: 95.4, width: 1920, height: 1080 };
  assert.deepEqual(proxyCommand("/v/in.mov", metadata, PREVIEW_TUNING, "libx264", "/v/.preview.part.mp4"), fixture.commands.proxy);
  assert.deepEqual(proxyCommand("/v/in.mov", { ...metadata, width: 720, height: 1281 }, PREVIEW_TUNING, "h264_videotoolbox", "/v/p.mp4"), fixture.commands.proxy_portrait);
});

