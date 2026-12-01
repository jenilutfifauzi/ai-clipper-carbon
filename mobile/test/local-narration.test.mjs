// The phone's port of Narrations and the speech engines (src/local/stores/narration.ts, voices.ts)
// against the backend's own app/narration.py, app/voices.py and app/kokoro.py, from
// test/fixtures/narration.json (make_narration_fixture.py): the script's sentences, file names, native
// Speeds, the Voice lists, the services' answers and failures, the refusals, the join's ffmpeg commands,
// and a real join made with this machine's ffmpeg, byte for byte.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { hasFfmpeg, nodeFfmpeg } from "./helpers/nodeFfmpeg.mjs";
import { loudnormJson } from "../src/local/render/renderer.ts";
import {
  joinCommands,
  nativeSpeed,
  NarrationFinished,
  NarrationRefused,
  NarrationRunner,
  safeName,
  SAMPLE_TEXTS,
  sentences,
  stamp,
} from "../src/local/stores/narration.ts";
import {
  DEFAULT_ELEVENLABS_MODEL,
  DEFAULT_TTS_GEMINI_MODEL,
  defaultEngine,
  elevenlabsError,
  elevenlabsVoice,
  GEMINI_VOICES,
  geminiAudio,
  geminiBody,
  geminiError,
  GeminiSpeech,
  KOKORO_VOICE_LIST,
  KOKORO_VOICES,
  OPENAI_VOICES,
  OpenAiSpeech,
  primaryLanguage,
  retryAfter,
  TransientSpeechError,
  wavBytes,
  wavPcm,
} from "../src/local/stores/voices.ts";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/narration.json", import.meta.url)));
const bytesOf = (base64) => new Uint8Array(Buffer.from(base64, "base64"));
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a script is split into the backend's sentences", () => {
  for (const each of fixture.sentences) assert.deepEqual(sentences(each.text), each.sentences, JSON.stringify(each.text));
  for (const [lang, text] of Object.entries(SAMPLE_TEXTS)) assert.deepEqual(sentences(text), fixture.sample_sentences[lang]);
  assert.deepEqual(SAMPLE_TEXTS, fixture.samples);
});

test("file names, native Speeds and the item's name are the backend's", () => {
  for (const each of fixture.safe) assert.equal(safeName(each.name), each.safe, each.name);
  for (const each of fixture.native_speed) {
    assert.equal(nativeSpeed({ takesSpeed: each.takes, speedRange: each.range }, each.speed), each.native, `${each.engine} ${each.speed}`);
  }
  const [y, m, d, h, min, s] = fixture.stamp.date;
  assert.equal(`Narration Heart ${stamp(new Date(y, m - 1, d, h, min, s))}.wav`, fixture.stamp.name);
});

test("the Voices are the backend's", () => {
  assert.deepEqual(GEMINI_VOICES, fixture.voices.gemini);
  assert.deepEqual(OPENAI_VOICES, fixture.voices.openai);
  assert.deepEqual(KOKORO_VOICE_LIST, fixture.voices.kokoro);
  assert.deepEqual(Object.fromEntries(KOKORO_VOICES), fixture.voices.kokoro_sids);
  for (const each of fixture.elevenlabs_voices) assert.deepEqual(elevenlabsVoice(each.voice), each.made, JSON.stringify(each.voice));
  assert.equal(DEFAULT_TTS_GEMINI_MODEL, fixture.settings_defaults.tts_gemini_model);
  assert.equal(DEFAULT_ELEVENLABS_MODEL, fixture.settings_defaults.elevenlabs_model);
});

const described = (error) => ({ kind: error.constructor.name, message: error.message, retry_after: error instanceof TransientSpeechError ? error.retryAfter : null });

test("the services' failures are told as the backend tells them", () => {
  const openai = new OpenAiSpeech({ tts_base_url: "https://api.openai.com/v1", tts_api_key: "k", tts_model: "gpt-4o-mini-tts", tts_voices: [], tts_style: null }, {});
  for (const each of fixture.errors) {
    const text = each.binary ? new TextDecoder().decode(bytesOf(each.body)) : each.body;
    const answer = { status: each.status, reason: each.reason, retryAfter: each.headers["retry-after"] ?? null, text };
    // Where the server's message says .env and restart, the phone's says Pengaturan.
    const phone = (expected) => ({ ...expected, message: expected.message.replace("in .env and restart", "in Pengaturan") });
    assert.deepEqual(described(geminiError(answer)), phone(each.gemini), `gemini ${each.status} ${each.body}`);
    assert.deepEqual(described(openai.error(answer)), phone(each.openai), `openai ${each.status} ${each.body}`);
    assert.deepEqual(described(elevenlabsError(answer)), phone(each.elevenlabs), `elevenlabs ${each.status} ${each.body}`);
  }
  for (const each of fixture.retry_after) assert.equal(retryAfter(each.header), each.secs, each.header);
});

test("an OpenAI-compatible service is labelled, styled and asked as the backend does", () => {
  for (const each of fixture.openai) {
    const engine = new OpenAiSpeech({ ...each.settings, tts_api_key: "k" }, {});
    assert.equal(engine.label, each.label);
    assert.equal(engine.service, each.service);
    assert.equal(engine.takesStyle, each.takes_style);
    assert.deepEqual(each.bodies, [
      engine.body("Hi.", "alloy", null, 1.0),
      engine.body("Hi.", "alloy", "  warm  ", 1.5),
      engine.body("Hi.", "alloy", " ", 0.7),
    ]);
  }
});

test("Gemini is asked and read as the backend does", async () => {
  for (const each of fixture.gemini_audio) {
    let read;
    try {
      const pcm = geminiAudio(each.answer);
      read = { samples: [...pcm.samples], rate: pcm.rate };
    } catch (error) {
      read = { error: error.message };
    }
    assert.deepEqual(read, each.read, JSON.stringify(each.answer));
  }
  for (const each of fixture.gemini_body) {
    assert.deepEqual(geminiBody(each.text, each.voice, each.style), each.body);
    let sent = null;
    const written = [];
    const deps = {
      fetch: async (url, init) => {
        sent = { url, body: JSON.parse(init.body) };
        return new Response(JSON.stringify(fixture.gemini_audio[0].answer), { status: 200 });
      },
      now: () => 0,
      writeWav: (path, pcm) => written.push([path, [...pcm.samples], pcm.rate]),
    };
    const engine = new GeminiSpeech({ gemini_api_key: "k", tts_gemini_model: "gemini-3.8-flash-lite-tts" }, deps);
    const secs = await engine.read(each.text, each.voice, each.style, 1, "/w/0.wav");
    assert.deepEqual(sent, { url: each.url, body: each.body });
    assert.deepEqual(written, [["/w/0.wav", fixture.gemini_audio[0].read.samples, 24000]]);
    assert.equal(secs, 5 / 24000);
  }
});

test("a WAV answer is read as the backend reads it, and a read sentence written as it writes one", () => {
  for (const each of fixture.wavs) {
    let read;
    try {
      const pcm = wavPcm(bytesOf(each.bytes), "OpenAI TTS");
      read = { samples: [...pcm.samples], rate: pcm.rate };
    } catch (error) {
      read = { error: error.message };
    }
    assert.deepEqual(read, each.read);
  }
  const written = wavBytes({ samples: Int16Array.from([1, -2, 3]), rate: 24000 });
  assert.deepEqual(wavPcm(written, "x"), { samples: Int16Array.from([1, -2, 3]), rate: 24000 });
  // Python's wave module writes these same bytes for a sentence (the real join's parts are its).
  const part = bytesOf(fixture.real_join.parts[0]);
  assert.deepEqual(wavBytes(wavPcm(part, "x")), part);
});

test("languages and the default engine are the backend's", () => {
  for (const each of fixture.primary_language) assert.equal(primaryLanguage(each.language), each.primary);
  for (const each of fixture.default_engine) {
    const engines = each.engines.map(([id, local]) => ({ id, local }));
    assert.equal(defaultEngine(engines, each.engines.map(([, , ready]) => ready), each.language), each.default, JSON.stringify(each));
  }
});

// A runner over fake engines and files in a temporary folder.
function fakeRunner({ engines, read, root = mkdtempSync(join(tmpdir(), "narration-")), ffmpeg = nodeFfmpeg.ffmpeg } = {}) {
  const added = [];
  const runner = new NarrationRunner({
    engines: async () => engines,
    ffmpeg,
    files: {
      mkdirs: (path) => mkdirSync(path, { recursive: true }),
      removeTree: (path) => rmSync(path, { recursive: true, force: true }),
      isFile: (path) => existsSync(path),
      replace: (from, to) => renameSync(from, to),
    },
    addMedia: async (path, name) => {
      const item = { id: `item${added.length}`, name, bytes: readFileSync(path) };
      added.push(item);
      return item;
    },
    workDir: join(root, "narrations"),
    samplesDir: join(root, "voice-samples"),
    now: () => new Date(2026, 11, 1, 9, 5, 7),
    newId: (() => {
      let n = 0;
      return () => `n${++n}`;
    })(),
  });
  return { runner, added, root, read };
}

function fakeEngine(id, label, { ready = true, takesStyle = false, takesSpeed = false, speedRange = [1, 1], read } = {}) {
  return {
    id,
    label,
    service: label,
    local: false,
    takesStyle,
    takesSpeed,
    speedRange,
    ready: async () => ready,
    load: async () => {},
    voices: async () => [{ id: "v1", name: "Voice one", detail: "", language: null }],
    read: read ?? (async () => {
      throw new Error("not read here");
    }),
  };
}

test("a Narration is refused as the backend refuses it", async () => {
  const { runner } = fakeRunner({
    engines: [fakeEngine("plain", "Plain"), fakeEngine("styled", "Styled", { takesStyle: true }), fakeEngine("off", "Off", { ready: false })],
  });
  for (const each of fixture.refusals) {
    const request = { pauses: 0.3, style: null, speed: 1, ...each.request };
    let refused = null;
    try {
      await runner.start(request);
    } catch (error) {
      if (!(error instanceof NarrationRefused)) throw error;
      refused = error.message;
    }
    assert.equal(refused, each.refused, JSON.stringify(each.request).slice(0, 80));
    while (runner.isBusy) await tick();
  }
});

test("the sentences are joined with the backend's ffmpeg commands", () => {
  for (const each of fixture.joins) {
    const { measure, level } = joinCommands(each.parts, each.lengths, each.pauses, each.speed, each.out);
    assert.deepEqual(measure, each.measure);
    assert.deepEqual(level(each.measured), each.level);
  }
});

test("a Narration is read, joined, levelled and added as the backend makes it", { skip: !hasFfmpeg }, async () => {
  const real = fixture.real_join;
  const parts = real.parts.map(bytesOf);
  let calls = 0;
  const engine = fakeEngine("cloud", "Cloud", {
    takesStyle: true,
    read: async (text, voice, style, speed, wav) => {
      calls += 1;
      // A passing failure on the second sentence, read again after the service's wait.
      if (calls === 2) throw new TransientSpeechError("busy", 0);
      const part = parts[text.startsWith("One") ? 0 : 1];
      writeFileSync(wav, part);
      assert.equal(speed, 1.0);
      assert.equal(style, "warm");
      return wavPcm(part, "x").samples.length / wavPcm(part, "x").rate;
    },
  });
  const { runner, added } = fakeRunner({ engines: [engine] });
  const id = await runner.start({ text: "One sentence. Two sentences!", engine: "cloud", voice: "v1", pauses: real.pauses, style: " warm ", speed: real.speed });
  const events = [];
  await new Promise((resolve) => runner.listen(id, (event) => (events.push(event), ["done", "failed", "cancelled"].includes(event[0]) && resolve())));
  assert.deepEqual(events.slice(0, -1), [
    ["progress", { stage: "Loading the voice", done: 0, of: 2 }],
    ["progress", { stage: "Reading", done: 0, of: 2 }],
    ["progress", { stage: "Reading", done: 1, of: 2 }],
    ["progress", { stage: "Reading", done: 2, of: 2 }],
    ["progress", { stage: "Levelling", done: 2, of: 2 }],
    ["progress", { stage: "Saving", done: 2, of: 2 }],
  ]);
  assert.equal(events.at(-1)[0], "done", JSON.stringify(events.at(-1)));
  assert.equal(added[0].name, fixture.stamp.name.replace("Heart", "Voice one"));
  assert.deepEqual(new Uint8Array(added[0].bytes), bytesOf(real.joined));
  assert.equal(runner.isBusy, false);
  assert.throws(() => runner.cancel(id), NarrationFinished);
  // Opened late, the stream still tells it all.
  const replayed = [];
  runner.listen(id, (event) => replayed.push(event));
  assert.deepEqual(replayed, events);
});

test("a cancel stops a Narration between sentences, and a sample is made once and kept", { skip: !hasFfmpeg }, async () => {
  const parts = fixture.real_join.parts.map(bytesOf);
  let reads = 0;
  let runner;
  let narrationId = null;
  const engine = fakeEngine("cloud", "Cloud", {
    read: async (text, voice, style, speed, wav) => {
      reads += 1;
      if (narrationId) {
        runner.cancel(narrationId);
        narrationId = null;
      }
      writeFileSync(wav, parts[0]);
      return 0.4;
    },
  });
  const made = fakeRunner({ engines: [engine] });
  runner = made.runner;
  const listened = new Promise((resolve) => {
    runner.start({ text: "One. Two. Three.", engine: "cloud", voice: "v1", pauses: 0.3, style: null, speed: 1 }).then((id) => {
      narrationId = id;
      runner.listen(id, (event) => ["done", "failed", "cancelled"].includes(event[0]) && resolve(event));
    });
  });
  assert.deepEqual(await listened, ["cancelled", {}]);
  assert.ok(reads <= 2);
  assert.equal(made.added.length, 0);

  reads = 0;
  const kept = await runner.sample("cloud", "v1", "id-ID");
  assert.equal(kept, join(made.root, "voice-samples", "cloud", "v1.id.wav"));
  assert.equal(reads, 2);
  assert.equal(await runner.sample("cloud", "v1", "id"), kept);
  assert.equal(reads, 2);
  assert.equal(await runner.sample("cloud", "v1", "fr").then((path) => path.endsWith("v1.en.wav")), true);
});
