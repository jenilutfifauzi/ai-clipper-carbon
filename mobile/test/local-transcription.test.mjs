import assert from "node:assert/strict";
import test from "node:test";
import {
  chunkProgress,
  DEFAULT_WHISPER_MODEL,
  downloadMessage,
  downloadProgress,
  linesOf,
  mediaWordsFailureName,
  mediaWordsName,
  needsCut,
  partAction,
  pauseNear,
  restore,
  SAMPLE_RATE,
  searchWindow,
  speechRanges,
  transcriptOf,
  whisperLanguage,
  whisperModel,
  whisperModelFor,
  wordsOfPieces,
} from "../src/local/stores/transcription.ts";

const piece = (text, t0, t1) => ({ text, t0, t1 });

test("the phone's models are multilingual ggml files, Small by default", () => {
  assert.equal(whisperModel(undefined).id, DEFAULT_WHISPER_MODEL);
  assert.equal(whisperModel("ggml-small-q5_1").url, "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin");
  assert.equal(whisperModel("no-such-model").id, DEFAULT_WHISPER_MODEL);
  assert.equal(whisperModel("ggml-tiny-q5_1").bytes, 32_152_673);
});

test("the server's Whisper model names map to the phone's ggml files by size", () => {
  assert.equal(whisperModelFor("mlx-community/whisper-large-v3-turbo")?.id, "ggml-large-v3-turbo-q5_0");
  assert.equal(whisperModelFor("deepdml/faster-whisper-large-v3-turbo-ct2")?.id, "ggml-large-v3-turbo-q5_0");
  assert.equal(whisperModelFor("small")?.id, "ggml-small-q5_1");
  assert.equal(whisperModelFor("openai/whisper-base")?.id, "ggml-base-q5_1");
  assert.equal(whisperModelFor("Systran/faster-whisper-medium")?.id, "ggml-medium-q5_0");
  assert.equal(whisperModelFor("ggml-tiny.bin")?.id, "ggml-tiny-q5_1");
  // English-only models and sizes the phone doesn't offer.
  assert.equal(whisperModelFor("small.en"), null);
  assert.equal(whisperModelFor("large-v2"), null);
  assert.equal(whisperModelFor(""), null);
});

test("a model's .part is taken up, started over or installed", () => {
  assert.equal(partAction(null, 100), "start");
  assert.equal(partAction(0, 100), "start");
  assert.equal(partAction(40, 100), "resume");
  assert.equal(partAction(100, 100), "whole");
  assert.equal(partAction(120, 100), "start");
});

test("a Job's language is whisper.cpp's, or detected", () => {
  assert.equal(whisperLanguage("id"), "id");
  assert.equal(whisperLanguage("pt-BR"), "pt");
  assert.equal(whisperLanguage("EN"), "en");
  assert.equal(whisperLanguage("jv"), "jw");
  assert.equal(whisperLanguage("fil"), "tl");
  assert.equal(whisperLanguage("auto"), "auto");
  assert.equal(whisperLanguage(""), "auto");
  assert.equal(whisperLanguage(null), "auto");
  assert.equal(whisperLanguage("xx"), "auto");
});

test("tokens join into Words where they don't start with a space", () => {
  const words = wordsOfPieces([
    piece(" Halo", 0, 40),
    piece(",", 40, 45),
    piece(" kita", 50, 80),
    piece(" mem", 90, 110),
    piece("buat", 110, 140),
    piece(" main", 150, 170),
    piece("-", 170, 172),
    piece("main", 172, 190),
    piece(" ", 190, 191),
    piece(" kok", 200, 220),
    piece("?", 220, 225),
  ]);
  assert.deepEqual(words, [
    { text: "Halo,", start: 0, end: 0.45 },
    { text: "kita", start: 0.5, end: 0.8 },
    { text: "membuat", start: 0.9, end: 1.4 },
    { text: "main-main", start: 1.5, end: 1.9 },
    { text: "kok?", start: 2, end: 2.25 },
  ]);
});

test("whisper.cpp's markers for what isn't speech are left out", () => {
  const words = wordsOfPieces([piece(" [", 0, 10), piece("BL", 10, 20), piece("ANK", 20, 30), piece("_AUDIO", 30, 40), piece("]", 40, 50), piece(" Ya", 60, 80)]);
  assert.deepEqual(words, [{ text: "Ya", start: 0.6, end: 0.8 }]);
});

test("Words heard on the joined speech go back onto the media's timeline (whisper_worker.restore)", () => {
  // Speech at 1–3 s and 10–12 s of a chunk that starts at 300 s: joined, 0–2 s and 2–4 s.
  const speech = [
    [1 * SAMPLE_RATE, 3 * SAMPLE_RATE],
    [10 * SAMPLE_RATE, 12 * SAMPLE_RATE],
  ];
  const words = restore(
    [
      { text: "satu", start: 0.5, end: 1 },
      { text: "dua", start: 2.5, end: 3 },
      // Its midpoint (2.1) is in the second range: its start is held at that range's start.
      { text: "tiga", start: 1.9, end: 2.3 },
    ],
    speech,
    300,
  );
  assert.deepEqual(words, [
    { text: "satu", start: 301.5, end: 302 },
    { text: "dua", start: 310.5, end: 311 },
    { text: "tiga", start: 310, end: 310.3 },
  ]);
  assert.deepEqual(restore([{ text: "x", start: 0, end: 1 }], [], 0), []);
});

test("lines end at a sentence's end, a pause or a length", () => {
  const word = (text, start) => ({ text, start, end: start + 0.3 });
  const lines = linesOf([word("Halo", 0), word("semua.", 0.4), word("Apa", 1), word("kabar", 1.4), word("lanjut", 3)]);
  assert.deepEqual(lines, [
    { text: "Halo semua.", start: 0, end: 0.7 },
    { text: "Apa kabar", start: 1, end: 1.7 },
    { text: "lanjut", start: 3, end: 3.3 },
  ]);
  const long = linesOf(Array.from({ length: 31 }, (_, i) => word("kata", i * 0.4)));
  assert.equal(long.length, 2);
  assert.equal(long[0].text.split(" ").length, 30);
});

test("a Transcript is the backend's shape", () => {
  const transcript = transcriptOf("id", [[{ text: "Halo.", start: 0, end: 0.5 }], [], [{ text: "Lagi", start: 301, end: 301.4 }]]);
  assert.deepEqual(Object.keys(transcript).sort(), ["language", "segments", "source", "words"]);
  assert.equal(transcript.source, "whisper");
  assert.equal(transcript.language, "id");
  assert.equal(transcript.words.length, 2);
  assert.deepEqual(transcript.segments, [
    { text: "Halo.", start: 0, end: 0.5 },
    { text: "Lagi", start: 301, end: 301.4 },
  ]);
});

test("whisper.cpp's VAD segments become sample ranges", () => {
  assert.deepEqual(
    speechRanges(
      [
        { t0: 150, t1: 300 },
        { t0: 10, t1: 100 },
        { t0: 290, t1: 400 },
        { t0: 900, t1: 2000 },
      ],
      10 * SAMPLE_RATE,
    ),
    [
      [0.1 * SAMPLE_RATE, 1 * SAMPLE_RATE],
      [1.5 * SAMPLE_RATE, 4 * SAMPLE_RATE],
      [9 * SAMPLE_RATE, 10 * SAMPLE_RATE],
    ],
  );
});

test("chunks are cut in the middle of the pause nearest the target (audio.pause_near)", () => {
  assert.equal(needsCut(0, 330), false);
  assert.equal(needsCut(0, 331), true);
  assert.deepEqual(searchWindow(300), [270, 330]);
  assert.deepEqual(searchWindow(10), [0, 40]);
  const s = (seconds) => seconds * SAMPLE_RATE;
  // A window of 60 s from 270 s: speech 0–20 s, 22–29 s, 31–60 s; pauses 20–22 s (middle 291) and 29–31 s (middle 300).
  const speech = [
    [s(0), s(20)],
    [s(22), s(29)],
    [s(31), s(60)],
  ];
  assert.equal(pauseNear(speech, s(60), 270, 300), 300);
  assert.equal(pauseNear(speech, s(60), 270, 290), 291);
  // Pauses shorter than MIN_PAUSE_SECS don't count; with none, the target itself.
  assert.equal(pauseNear([[s(0), s(30)], [s(30.1), s(60)]], s(60), 270, 300), 300);
  // Silence before the first speech counts.
  assert.equal(pauseNear([[s(10), s(60)]], s(60), 270, 280), 275);
});

test("what the Job says while the model downloads and Whisper hears", () => {
  assert.equal(downloadMessage(12_400_000, 190_085_487), "Downloading the Whisper model, the first time only: 12 of 190 MB.");
  assert.equal(downloadMessage(3_000_000, null), "Downloading the Whisper model, the first time only: 3 MB.");
  assert.equal(downloadProgress(95_042_743, 190_085_487), 50);
  assert.equal(downloadProgress(1, null), 0);
  assert.equal(chunkProgress(300, 600, 0.5, 900), 50);
  assert.equal(chunkProgress(0, 300, 2, 900), 33.3);
  assert.equal(chunkProgress(0, 0, 1, 0), 0);
});

test("Media Words' files are named as the server names them", () => {
  assert.equal(mediaWordsName("id", "ggml-small-q5_1"), "id-ggml-small-q5_1.json");
  assert.equal(mediaWordsName("pt-BR", "deepdml/faster-whisper-large-v3-turbo-ct2"), "pt-BR-deepdml_faster-whisper-large-v3-turbo-ct2.json");
  assert.equal(mediaWordsFailureName("id", "ggml-small-q5_1"), "id-ggml-small-q5_1.failed.json");
});
