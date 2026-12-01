import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { provideFfmpeg } from "../src/local/native/ffmpeg.ts";
import { checkedEffects, effectChain, effects } from "../src/local/render/audioEffects.ts";
import { RENDER_TUNING } from "../src/local/render/config.ts";
import { encoderArgs, exportSettings, outputSize } from "../src/local/render/encoding.ts";
import { metricsOf, setFaces } from "../src/local/render/fonts.ts";
import { provideRenderIo } from "../src/local/render/io.ts";
import { pictureLayoutName, pictureLayoutRaster } from "../src/local/render/plannerText.ts";
import { command, measureCommand, pictureLayouts, Renderer, RenderStopped, runnerArgs, tempoStages } from "../src/local/render/renderer.ts";
import { scaledPlan } from "../src/local/render/scaledPlan.ts";

// test/fixtures/make_render_fixture.py: the backend's plans and the exact arguments its Renderer runs.
const FIXTURE = JSON.parse(readFileSync(new URL("./fixtures/render.json", import.meta.url), "utf8"));
const SOURCE = "/job/source.mp4";
const FACES = JSON.parse(readFileSync(new URL("../assets/backend/fonts/faces.json", import.meta.url), "utf8"));
setFaces(
  FACES.map((face) => {
    const path = new URL(`../assets/backend/fonts/${face.file}`, import.meta.url).pathname;
    return { id: face.id, path, metrics: metricsOf(new Uint8Array(readFileSync(path))), sha256: face.sha256, label: face.label, bundled: true };
  }),
);

// A runner that answers as the fixture's fake subprocess did: loudnorm's JSON, the item's loudness
// for a Normalize measurement.
const ran = [];
provideFfmpeg({
  ffmpeg: async (args) => {
    ran.push(args);
    const joined = args.join(" ");
    const item = joined.includes("print_format=json[measured]") && !joined.includes("loudnorm=I=");
    const json = { ...FIXTURE.loudnorm, input_i: item ? String(FIXTURE.item_lufs) : FIXTURE.loudnorm.input_i };
    return { code: 0, log: `[Parsed_loudnorm_0 @ 0x1] \n${JSON.stringify(json, null, 4)}` };
  },
  ffprobe: async () => ({ code: 0, output: "" }),
  fontsDir: async () => "/fonts",
});
provideRenderIo({
  readText: async () => "",
  readBytes: async () => new Uint8Array(),
  writeText: async () => {},
  writeBytes: async () => {},
  exists: async () => false,
  remove: async () => {},
  rename: async () => {},
  copy: async () => {},
  makeDir: async () => {},
  list: async () => [],
  tempDir: async () => "/tmp/x",
});

const takeRan = () => ran.splice(0, ran.length);

for (const given of FIXTURE.cases) {
  test(`the encode's command is the backend's: ${given.name}`, async () => {
    const renderer = new Renderer();
    const plan = given.plan;
    const levelled = await renderer.levelled(SOURCE, plan, given.files, null);
    takeRan();
    assert.deepEqual(
      [...levelled.segments, ...levelled.audio].map((item) => item.audio_effects.map((effect) => effect.params.gain ?? null)),
      given.gains,
    );
    const exported = exportSettings(given.export);
    const drawn = scaledPlan(levelled, outputSize(exported, [plan.width, plan.height]));
    const fonts = "/job/clips/.c1.part.fonts";
    // The pictures the render takes, rasterised at its size and named as the backend's.
    const layouts = pictureLayouts(plan, exported);
    assert.deepEqual(layouts.map((layout) => [layout.scale, ...pictureLayoutRaster(layout)]), given.scales);
    assert.deepEqual(layouts.map(pictureLayoutName), Object.keys(given.pictures));
    const pictures = given.pictures;
    const built =
      given.still_at === null
        ? command(
            RENDER_TUNING, SOURCE, drawn, exported.loudness === null ? null : FIXTURE.loudnorm, given.encoder, "/job/clips/.c1.part.mp4",
            "/job/clips/.c1.part.jpg", given.subtitles, given.logo, given.files, null, fonts, pictures, given.above, exported,
          )
        : command(
            RENDER_TUNING, SOURCE, drawn, null, "png", "/job/exports/.f.part.png", "/job/exports/.f.part.png", given.subtitles, given.logo,
            given.files, null, fonts, pictures, given.above, exported, { still_at: given.still_at },
          );
    assert.deepEqual(built, given.command);
    assert.deepEqual(measureCommand(RENDER_TUNING, SOURCE, levelled, -14, given.files), given.measure);
  });

  test(`the sound alone is made as the backend makes it: ${given.name}`, async () => {
    const renderer = new Renderer();
    takeRan();
    await renderer.renderAudio(SOURCE, given.plan, "/job/exports/c1.wav", "wav", -16, given.files);
    assert.deepEqual(takeRan(), given.audio_wav.map(runnerArgs));
    await renderer.renderAudio(SOURCE, given.plan, "/job/exports/c1.m4a", "m4a", null, given.files);
    assert.deepEqual(takeRan(), given.audio_m4a.map(runnerArgs));
    const alone = [
      ...given.plan.segments.slice(0, 3).map((segment) => ({
        ...given.plan, segments: [{ ...segment, start: 0.0, end: Math.round((segment.end - segment.start) * 1000) / 1000 }], audio: [], transitions: [],
      })),
      ...given.plan.audio.slice(0, 2).map((event) => ({
        ...given.plan, segments: [], audio: [{ ...event, start: 0.0, end: Math.round((event.end - event.start) * 1000) / 1000 }], transitions: [],
      })),
    ];
    assert.equal(alone.length, given.sounds.length);
    for (const [i, plan] of alone.entries()) {
      await renderer.saveSound(SOURCE, plan, "/job/sound.wav", given.files);
      assert.deepEqual(takeRan(), given.sounds[i].map(runnerArgs), `sound ${i}`);
    }
  });
}

test("the runner is handed the command without -progress pipe:1 and -nostats", () => {
  assert.deepEqual(runnerArgs(["-hide_banner", "-nostats", "-v", "error", "-progress", "pipe:1", "-i", "a"]), ["-hide_banner", "-v", "error", "-i", "a"]);
});

test("a stopped Renderer runs nothing more", async () => {
  const renderer = new Renderer();
  renderer.stop();
  await assert.rejects(renderer.saveSound(SOURCE, FIXTURE.cases[0].plan, "/job/s.wav", {}), RenderStopped);
});

test("tempo stages multiply to the speed, each within atempo's range", () => {
  assert.deepEqual(tempoStages(4), [2, 2]);
  assert.deepEqual(tempoStages(0.2), [0.5, 0.5, 0.8]);
});

test("encoder arguments follow the tier, the codec and CBR", () => {
  assert.deepEqual(encoderArgs(exportSettings(), 30, "libx264", [1080, 1920]).args, [
    "-c:v", "libx264", "-preset", "fast", "-crf", "20", "-maxrate", "12M", "-bufsize", "12M", "-profile:v", "high",
  ]);
  assert.deepEqual(encoderArgs(exportSettings({ codec: "av1", bitrate: { mode: "cbr", kbps: 5500 } }), 30, "libsvtav1", [1080, 1920]), {
    args: ["-c:v", "libsvtav1", "-preset", "8", "-b:v", "5500k"], bitrate_fallback: true,
  });
});

test("every audio effect builds at its defaults, and checks refuse what the backend refuses", () => {
  for (const effect of effects()) {
    if (effect.id === "normalize") continue;
    const [checked] = checkedEffects([{ id: effect.id, params: {}, enabled: true }], "x");
    assert.ok(effectChain([checked], 48000, 2).length >= 2, effect.id);
  }
  assert.throws(() => checkedEffects([{ id: "bass", params: { gain: 20 }, enabled: true }], "Segment s1"), /gain is 20; it is 0 to 12/);
});
