import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { describe as describeFont, slug, statics, BadFont, VariableFont } from "../src/local/stores/fontsParse.ts";
import {
  captionStyle,
  estimatedBytes,
  exportEstimate,
  exportSettings,
  hookStyle,
  Invalid,
  joinTransition,
  knowFonts,
  presetBody,
  starred,
  textStyle,
  validate,
  watermarkStyle,
} from "../src/local/stores/libraryValidation.ts";
import { BadCube, cubeText, fitTable, parseCube, uniqueName } from "../src/local/stores/looksCube.ts";
import { BadMedia, bytesReader, checkLimits, imageSize, probe } from "../src/local/stores/mediaProbe.ts";

const asset = (path) => new URL(`../assets/backend/${path}`, import.meta.url);
const json = (path) => JSON.parse(readFileSync(asset(path), "utf8"));
const faces = json("fonts/faces.json");
knowFonts(() => faces.map((face) => face.id));

function invalid(run) {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof Invalid, String(error));
    return error.errors;
  }
  assert.fail("expected the body to be refused");
}

test("styles left out take the backend's defaults", () => {
  const defaults = json("style-defaults.json");
  assert.deepEqual(validate(textStyle, {}), defaults.text_style);
  assert.deepEqual(validate(captionStyle, {}), defaults.caption);
  assert.deepEqual(validate(hookStyle, {}), defaults.hook);
  assert.deepEqual(validate(watermarkStyle, {}), defaults.watermark);
  assert.deepEqual(validate(joinTransition, {}), defaults.join_transition);
});

test("the built-in Text and Style Presets validate as they are", () => {
  for (const preset of json("text-presets.json")) assert.deepEqual(validate(textStyle, preset.style), preset.style, preset.id);
  for (const preset of json("style-presets.json")) {
    assert.deepEqual(validate(captionStyle, preset.caption), preset.caption, preset.id);
    assert.deepEqual(validate(hookStyle, preset.hook), preset.hook, preset.id);
  }
});

test("a style's values are refused as pydantic refuses them", () => {
  const errors = invalid(() => validate(textStyle, { size: 4, colour: "red", font: "nope", stroke_width: 1.5 }));
  assert.deepEqual(
    errors.map(({ type, loc, msg }) => ({ type, loc, msg })),
    [
      { type: "value_error", loc: ["body", "font"], msg: `Value error, No font 'nope'; the fonts are ${faces.map((face) => face.id).join(", ")}` },
      { type: "greater_than_equal", loc: ["body", "size"], msg: "Input should be greater than or equal to 16" },
      { type: "string_pattern_mismatch", loc: ["body", "colour"], msg: "String should match pattern '^#[0-9A-Fa-f]{6}$'" },
      { type: "int_from_float", loc: ["body", "stroke_width"], msg: "Input should be a valid integer, got a number with a fractional part" },
    ],
  );
  assert.equal(validate(textStyle, { colour: "#ff00aa" }).colour, "#FF00AA");
});

test("an old Caption Style's hard shadow is read in today's shape", () => {
  const style = validate(captionStyle, { shadow: 4, shadow_colour: "#112233" });
  assert.equal(style.shadow.colour, "#112233");
  assert.equal(style.shadow.opacity, 1);
  assert.ok(Math.abs(style.shadow.distance - 4 * Math.SQRT2) < 1e-9);
});

test("a Style Preset's body forbids fields it hasn't got and strips its name", () => {
  const errors = invalid(() => validate(presetBody, { name: "  ", colour: 1 }));
  assert.deepEqual(
    errors.map(({ type, loc }) => ({ type, loc })),
    [
      { type: "string_too_short", loc: ["body", "name"] },
      { type: "extra_forbidden", loc: ["body", "colour"] },
    ],
  );
  assert.equal(validate(presetBody, { name: "  Mine " }).name, "Mine");
});

test("Export Settings take only the listed frame rates and loudness", () => {
  const errors = invalid(() => validate(exportSettings, { fps: 31, loudness: -20, resolution: 900 }));
  assert.deepEqual(
    errors.map(({ msg }) => msg),
    [
      "Input should be 720, 1080, 1440 or 2160",
      "Value error, The frame rate must be one of 23.976, 24, 25, 29.97, 30, 50, 59.94, 60, got 31.0",
      "Input should be -14 or -16",
    ],
  );
});

test("the export estimate is the backend's formula", () => {
  // Each computed by backend/app/encoding.py's estimated_bytes.
  const cases = [
    [{}, 30, 60, "9:16", 61440000],
    [{ codec: "hevc", resolution: 1440, quality: "high" }, 59.94, 45.5, "16:9", 195030062],
    [{ resolution: 720, quality: "smallest", codec: "av1" }, 24, 12.3, "4:5", 1256138],
    [{ bitrate: { mode: "cbr", kbps: 12000 } }, 30, 10, "1:1", 15240000],
  ];
  const sizes = { "9:16": [1080, 1920], "4:5": [1080, 1350], "1:1": [1080, 1080], "16:9": [1920, 1080] };
  for (const [given, fps, secs, aspect, bytes] of cases) {
    const estimate = validate(exportEstimate, { settings: given, fps, secs, aspect });
    assert.equal(estimatedBytes(estimate.settings, estimate.settings.fps || estimate.fps, estimate.secs, sizes[estimate.aspect]), bytes);
  }
});

test("starred effects are ids, each at most once", () => {
  assert.deepEqual(validate(starred, ["denoise", "film-grain"]), ["denoise", "film-grain"]);
  const errors = invalid(() => validate(starred, ["denoise", "denoise"]));
  assert.equal(errors[0].msg, "Value error, an effect is starred at most once");
});

// A sample .cube (TITLE with an accent), as the backend's fit was computed for it.
function sampleCube() {
  const size = 5;
  const grid = Array.from({ length: size }, (_, i) => i / (size - 1));
  const lines = ['TITLE "Warm é"', `LUT_3D_SIZE ${size}`];
  for (const b of grid) {
    for (const g of grid) {
      for (const r of grid) {
        const values = [Math.min(1, 0.9 * r ** 0.8 + 0.1 * g), Math.min(1, 0.95 * g ** 1.1 + 0.05 * b), Math.min(1, 0.8 * b + 0.15 * r ** 2)];
        lines.push(values.map((value) => value.toFixed(6)).join(" "));
      }
    }
  }
  return lines.join("\n") + "\n";
}

test("an Imported Look's table is fitted as the backend fits it", () => {
  const { title, table } = parseCube(sampleCube());
  assert.equal(title, "Warm é");
  const fit = fitTable(table);
  // backend/app/looks.py's fit_table of the same file.
  const matrix = [
    [0.946608, 0.099544, -7e-6],
    [-0.000834, 0.950879, 0.049127],
    [0.142514, -0.009613, 0.787482],
  ];
  const entries = [0.002146, 0.31642, 0.549531, 0.784083, 0.952924, 0.001657, 0.219962, 0.46953, 0.766426, 1.0, 0.0, 0.239077, 0.494047, 0.780889, 1.0];
  matrix.forEach((row, i) => row.forEach((value, j) => assert.ok(Math.abs(fit.matrix[i][j] - value) < 1e-4, `matrix ${i},${j}`)));
  const got = [0, 1, 2].flatMap((c) => [0, 64, 128, 200, 255].map((i) => fit.tables[c][i]));
  got.forEach((value, i) => assert.ok(Math.abs(value - entries[i]) < 1e-3, `table entry ${i}: ${value} vs ${entries[i]}`));
  assert.equal(fit.tables[0].length, 256);
});

test("an identity table fits as the identity", () => {
  const rows = [];
  for (const b of [0, 1]) for (const g of [0, 1]) for (const r of [0, 1]) rows.push(`${r} ${g} ${b}`);
  const fit = fitTable(parseCube(`LUT_3D_SIZE 2\n${rows.join("\n")}\n`).table);
  assert.deepEqual(fit.matrix, [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ]);
  assert.equal(fit.tables[1][255], 1);
  assert.equal(fit.tables[2][128], 0.501961);
});

test("a .cube domain is resampled onto 0..1 and written back as lut3d reads it", () => {
  const rows = [];
  for (const b of [0, 1]) for (const g of [0, 1]) for (const r of [0, 1]) rows.push(`${r} ${g} ${b}`);
  const { table } = parseCube(`DOMAIN_MIN 0 0 0\nDOMAIN_MAX 2 2 2\nLUT_3D_SIZE 2\n${rows.join("\n")}\n`);
  assert.deepEqual(Array.from(table.values), [0, 0, 0, 0.5, 0, 0, 0, 0.5, 0, 0.5, 0.5, 0, 0, 0, 0.5, 0.5, 0, 0.5, 0, 0.5, 0.5, 0.5, 0.5, 0.5]);
  assert.ok(cubeText(table, "Wärm").startsWith('TITLE "W\\u00e4rm"\nLUT_3D_SIZE 2\n0.000000 0.000000 0.000000\n0.500000 0.000000'));
});

test("a .cube file that isn't a 3D table is refused naming its line", () => {
  const message = (text) => {
    try {
      parseCube(text);
    } catch (error) {
      assert.ok(error instanceof BadCube);
      return error.message;
    }
    assert.fail("expected BadCube");
  };
  assert.equal(message("# a comment\nLUT_1D_SIZE 4\n"), "Line 2: a 1D table; only 3D tables can be imported");
  assert.equal(message("LUT_3D_SIZE 66\n"), "Line 1: a table 66 a side; it can be 2 to 65");
  assert.equal(message("LUT_3D_SIZE two\n"), "Line 1: LUT_3D_SIZE needs a whole number");
  assert.equal(message("0 0 0\n"), "Line 1: a row before LUT_3D_SIZE");
  assert.equal(message("LUT_3D_SIZE 2\n0 0 0\n1 x 0\n"), "Line 3: expected three numbers");
  assert.equal(message("LUT_3D_SIZE 2\n0 0 0\n"), "Line 2: the file ends after 1 rows; a table 2 a side has 8");
  assert.equal(message("TITLE \"x\"\n"), "Line 1: no LUT_3D_SIZE: only 3D tables can be imported");
  assert.equal(message(`DOMAIN_MIN 1 0 0\nLUT_3D_SIZE 2\n${"0 0 0\n".repeat(8)}`), "The domain of R is empty: DOMAIN_MAX must be above DOMAIN_MIN");
  assert.equal(message(`LUT_3D_SIZE 2\n${"0 0 0\n".repeat(9)}`), "Line 10: more rows than a table 2 a side has (8)");
});

test("an Imported Look's name is unique among the Looks", () => {
  assert.equal(uniqueName("Teal", new Set(["Teal", "Teal (2)"])), "Teal (3)");
  assert.equal(uniqueName("x".repeat(50), new Set()), "x".repeat(40));
});

// ---- Media ----

const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};
const u32 = (value) => new Uint8Array([(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]);
const u16 = (value) => new Uint8Array([(value >> 8) & 255, value & 255]);
const text = (value) => new Uint8Array([...value].map((char) => char.charCodeAt(0)));
const zeros = (n) => new Uint8Array(n);
const box = (type, ...body) => {
  const contents = concat(...body);
  return concat(u32(contents.length + 8), text(type), contents);
};

// A minimal MP4: a video track of `frames` frames over `secs`, `width`×`height`, turned a quarter
// when `rotated`, and a sound track when `sound`.
function mp4({ secs, frames, width, height, rotated = false, sound = true }) {
  const matrix = rotated ? concat(u32(0), u32(0x10000), zeros(4), u32(0xffff0000), zeros(20)) : concat(u32(0x10000), zeros(12), u32(0x10000), zeros(16));
  const track = (handler, entry, samples) =>
    box(
      "trak",
      box("tkhd", zeros(40), matrix, u32(width << 16), u32(height << 16)),
      box(
        "mdia",
        box("mdhd", zeros(12), u32(30000), u32(secs * 30000), zeros(4)),
        box("hdlr", zeros(8), text(handler), zeros(12)),
        box("minf", box("stbl", box("stsd", zeros(4), u32(1), entry), box("stts", zeros(4), u32(1), u32(samples), u32(1000)))),
      ),
    );
  const video = concat(u32(86), text("avc1"), zeros(24), u16(width), u16(height), zeros(50));
  const audio = concat(u32(36), text("mp4a"), zeros(28));
  return concat(
    box("ftyp", text("isom"), zeros(4)),
    box("moov", box("mvhd", zeros(12), u32(1000), u32(secs * 1000), zeros(80)), track("vide", video, frames), ...(sound ? [track("soun", audio, 100)] : [])),
  );
}

test("a video's length, size, rate and sound are read from its MP4 header", () => {
  assert.deepEqual(probe(bytesReader(mp4({ secs: 10, frames: 300, width: 1920, height: 1080 }))), {
    kind: "video",
    format: "mp4",
    duration: 10,
    width: 1920,
    height: 1080,
    hasAudio: true,
    fps: 30,
  });
  const turned = probe(bytesReader(mp4({ secs: 4, frames: 100, width: 1920, height: 1080, rotated: true, sound: false })));
  assert.deepEqual([turned.width, turned.height, turned.hasAudio, turned.fps], [1080, 1920, false, 25]);
});

test("pictures are sized from their headers", () => {
  const png = concat(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), u32(13), text("IHDR"), u32(640), u32(480), zeros(40));
  assert.deepEqual(imageSize(bytesReader(png)), { format: "png", width: 640, height: 480 });
  const jpeg = concat(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), u16(16), zeros(14), new Uint8Array([0xff, 0xc0]), u16(17), new Uint8Array([8]), u16(99), u16(201), zeros(20));
  assert.deepEqual(imageSize(bytesReader(jpeg)), { format: "jpeg", width: 201, height: 99 });
  const webp = concat(text("RIFF"), zeros(4), text("WEBPVP8X"), zeros(8), new Uint8Array([149, 0, 0, 74, 0, 0]), zeros(20));
  assert.deepEqual(imageSize(bytesReader(webp)), { format: "webp", width: 150, height: 75 });
});

test("a WAV's length is its data over its byte rate", () => {
  const le32 = (value) => new Uint8Array([value & 255, (value >> 8) & 255, (value >> 16) & 255, (value >>> 24) & 255]);
  const wav = concat(text("RIFF"), le32(36 + 96000), text("WAVE"), text("fmt "), le32(16), zeros(4), le32(48000), le32(48000 * 2), zeros(4), text("data"), le32(96000), zeros(96000));
  const probed = probe(bytesReader(wav));
  assert.equal(probed.kind, "audio");
  assert.equal(probed.duration, 1);
});

test("an upload the Media Library doesn't take is refused as the server refuses it", () => {
  assert.throws(() => probe(bytesReader(text("hello, world, not media"))), {
    message: "That file couldn't be read. Upload an MP4, MOV or WebM video, an MP3, M4A, WAV or AAC song, or a PNG, JPEG or WebP image",
  });
  const long = probe(bytesReader(mp4({ secs: 200, frames: 6000, width: 1280, height: 720 })));
  assert.throws(() => checkLimits(1000, long), (error) => error instanceof BadMedia && error.message === "Video can be 3 minutes long at most");
  const image = { kind: "image", format: "png", duration: 0, width: 1, height: 1, hasAudio: false, fps: null };
  assert.throws(() => checkLimits(6 * 2 ** 20, image), { message: "Image can be 5 MB at most" });
  assert.throws(() => checkLimits(501 * 10 ** 6, long), { message: "A file can be 500 MB at most" });
});

// ---- Fonts ----

test("an imported font is described as fontTools describes it", () => {
  const bytes = new Uint8Array(readFileSync(asset("fonts/Kanit-BlackItalic.ttf")));
  const [font] = statics(bytes);
  assert.equal(font, bytes);
  const described = describeFont(font);
  // backend/app/fonts.py's _describe and planner.py's font_metrics of the same file.
  assert.deepEqual(
    [described.label, described.family, described.typographic_family, described.weight, described.italic, described.restricted],
    ["Kanit Black Italic", "Kanit Black Italic", "Kanit", 900, true, false],
  );
  assert.deepEqual([described.units, described.em, described.ascent, described.cap_height, described.descent], [1580, 1000, 1180, 644, 395]);
  assert.equal(slug(described.postscript_name), "kanit-blackitalic");
});

test("a font that can't be read, or a variable one, isn't imported", () => {
  assert.throws(() => statics(text("not a font at all")), BadFont);
  const bytes = new Uint8Array(readFileSync(asset("fonts/Lobster-Regular.ttf")));
  const variable = bytes.slice();
  // Its first table named fvar, as a variable font has one.
  variable.set(text("fvar"), 12);
  assert.throws(() => statics(variable), VariableFont);
});
