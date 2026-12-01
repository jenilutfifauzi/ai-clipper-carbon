// The phone's whole chain, from a saved Candidate to the encode's ffmpeg arguments, against the
// backend's (test/fixtures/make_preview_fixture.py): the editor's Preview Plan (render/editor.ts, by
// rendering.candidate_plan and the planner), its ASS script, and Renderer._command at the default
// Export Settings.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { CAMERA_TUNING, RENDER_TUNING } from "../src/local/render/config.ts";
import { previewPlan } from "../src/local/render/editor.ts";
import { EXPORT_SETTINGS, outputSize } from "../src/local/render/encoding.ts";
import { FALLBACK_FACE, metricsOf, setFaces } from "../src/local/render/fonts.ts";
import { command } from "../src/local/render/renderer.ts";
import { ass } from "../src/local/render/rendererDraw.ts";
import { scaledPlan } from "../src/local/render/scaledPlan.ts";
import { resolvedStyles } from "../src/local/render/styles.ts";
import { savedWordsOf, transcriptWords, wordsFile } from "../src/local/render/rendering.ts";
import { knowFonts } from "../src/local/stores/libraryValidation.ts";
import { BUILTIN_STYLE_PRESETS } from "./helpers/stylePresets.mjs";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/preview.json", import.meta.url), "utf8"));
const FONTS = new URL("../assets/backend/fonts/", import.meta.url);
const faces = JSON.parse(readFileSync(new URL("faces.json", FONTS), "utf8"));
setFaces([
  ...faces.map((face) => {
    const path = new URL(face.file, FONTS).pathname;
    return { id: face.id, path, metrics: metricsOf(new Uint8Array(readFileSync(path))), sha256: face.sha256, family: face.family, label: face.label, bundled: true };
  }),
  { id: FALLBACK_FACE, path: null, metrics: null, sha256: "", family: "NotoSansSC Bold", label: "NotoSansSC Bold", bundled: true },
]);

knowFonts(() => faces.map((face) => face.id));

const { transcript, model } = fixture;
const presets = (presetId, overrides) => resolvedStyles(BUILTIN_STYLE_PRESETS, presetId, overrides);

for (const each of fixture.cases) {
  test(`${each.name}: the Preview Plan and the encode are the backend's`, () => {
    const metadata = each.name === "manual" ? { duration: 60, fps: 25, width: 1080, height: 1920, codec: "h264" } : { duration: 60, fps: 30, width: 1920, height: 1080, codec: "h264" };
    const job = { id: "job1", options: { captions: each.captions, language: "id" }, preparing: [], transcribing: [], metadata };
    const saved = {
      words: (start, end) => savedWordsOf(fixture.files[wordsFile(start, end)], start, end, "id", model),
      analysis: () => null,
      atHand: (start, end) => savedWordsOf(fixture.files[wordsFile(start, end)], start, end, "id", model) ?? transcriptWords(transcript, start, end, 60),
    };
    const preview = previewPlan(job, transcript, each.candidate, saved, presets, CAMERA_TUNING, null, { find: (id) => fixture.items[id] ?? null });
    assert.deepEqual(JSON.parse(JSON.stringify(preview)), each.preview);
    const plan = preview.plan;
    const script = plan.captions.length || plan.hook ? ass(plan) : null;
    assert.equal(script, each.script);
    const drawn = scaledPlan(plan, outputSize(EXPORT_SETTINGS, [plan.width, plan.height]));
    const subtitles = script === null ? null : "/job/clips/.out.part.ass";
    const args = command(
      RENDER_TUNING, "/job/master.mp4", drawn, null, "libx264", "/job/clips/.out.part.mp4", "/job/clips/.out.part.jpg", subtitles,
      null, fixture.media_files, null, "/job/clips/.out.part.fonts", {}, null, EXPORT_SETTINGS,
    );
    assert.deepEqual(args, each.command);
  });
}

// The same chain run for real with this machine's ffmpeg, as the phone's runner would run it: the
// Renderer encodes a captioned, hooked Candidate of a test video to an MP4 and its poster, draws a
// frame, and mixes its sound alone.
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import { provideFfmpeg } from "../src/local/native/ffmpeg.ts";
import { provideRenderIo } from "../src/local/render/io.ts";
import { Renderer } from "../src/local/render/renderer.ts";
import { hasFfmpeg, nodeFfmpeg } from "./helpers/nodeFfmpeg.mjs";
import { nodeIo } from "./helpers/nodeIo.mjs";

test("a Candidate renders end to end with ffmpeg", { skip: !hasFfmpeg }, async () => {
  provideFfmpeg(nodeFfmpeg);
  provideRenderIo(nodeIo);
  const folder = mkdtempSync(join(tmpdir(), "render-e2e-"));
  try {
    const source = join(folder, "master.mp4");
    const made = spawnSync("ffmpeg", [
      "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=16", "-f", "lavfi", "-i", "sine=frequency=330:duration=16",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", source,
    ]);
    assert.equal(made.status, 0, String(made.stderr));
    const each = fixture.cases.find((c) => c.name === "hooked");
    const metadata = { duration: 16, fps: 30, width: 640, height: 360, codec: "h264" };
    const job = { id: "job1", options: { captions: true, language: "id" }, preparing: [], transcribing: [], metadata };
    const saved = { words: () => null, analysis: () => null, atHand: (start, end) => transcriptWords(transcript, start, end, 16) };
    const { plan } = previewPlan(job, transcript, each.candidate, saved, presets, CAMERA_TUNING);
    const settings = { ...EXPORT_SETTINGS, resolution: 720, loudness: -14 };
    const renderer = new Renderer();
    const progress = [];
    const encoded = await renderer.render(source, plan, join(folder, "clip.mp4"), join(folder, "clip.jpg"), (done) => progress.push(done), null, {}, {}, settings, join(folder, "measured"));
    assert.equal(encoded.encoder, "libx264");
    const probed = JSON.parse(spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height:format=duration", "-of", "json", join(folder, "clip.mp4")]).stdout);
    assert.deepEqual(probed.streams.map((s) => s.codec_type).sort(), ["audio", "video"]);
    const video = probed.streams.find((s) => s.codec_type === "video");
    assert.deepEqual([video.width, video.height], [720, 1280]);
    assert.ok(Math.abs(Number(probed.format.duration) - 12) < 0.2, probed.format.duration);
    assert.ok(statSync(join(folder, "clip.jpg")).size > 1000);
    await renderer.frame(source, plan, 3.0, join(folder, "frame.png"), null, {}, {}, settings);
    assert.ok(statSync(join(folder, "frame.png")).size > 1000);
    await renderer.renderAudio(source, plan, join(folder, "clip.wav"), "wav", -14, {}, join(folder, "measured"));
    assert.ok(statSync(join(folder, "clip.wav")).size > 100_000);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
