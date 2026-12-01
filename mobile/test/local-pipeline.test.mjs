// The phone's render pipeline pieces against the backend's own (test/fixtures/make_pipeline_fixture.py):
// caption files, Export file names, the Scene Detector, and rendering.py's ranges and Words.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { mainTrack } from "../src/local/render/candidateModel.ts";
import { analysisFile, sceneCommand, scenesOf } from "../src/local/render/analysis.ts";
import { captionFile } from "../src/local/render/captionFiles.ts";
import { ANALYSIS_TUNING } from "../src/local/render/config.ts";
import { frameName } from "../src/local/render/exportFiles.ts";
import { analysedRange, mediaSegmentWords, neededAnalysis, transcriptWords, wordsFile } from "../src/local/render/rendering.ts";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/pipeline.json", import.meta.url), "utf8"));
const asWords = (rows) => rows.map(([text, start, end]) => ({ text, start, end }));
const rows = (words) => words.map((word) => [word.text, word.start, word.end]);

test("caption files are the backend's, byte for byte", () => {
  assert.equal(captionFile(fixture.cues, "srt"), fixture.captions.srt);
  assert.equal(captionFile(fixture.cues, "vtt"), fixture.captions.vtt);
});

test("a saved frame is named as the backend names it", () => {
  for (const [at, fps, duration, name] of fixture.frames) assert.equal(frameName("abcd1234", at, fps, duration), name, `${at} @ ${fps}`);
});

test("the Scene Detector runs and reads scdet as the backend does", () => {
  const { command, scenes, log, start, duration } = fixture.scenes;
  assert.deepEqual(sceneCommand("/job/master.mp4", start, duration, ANALYSIS_TUNING), command);
  assert.deepEqual(scenesOf(log, duration).map((scene) => [scene.start, scene.end]), scenes);
  assert.deepEqual([analysisFile(1.2345, 99.9995), wordsFile(1.2345, 99.9995)], fixture.analysis_file);
});

test("a Segment's analysed range and needed analysis are the backend's", () => {
  const landscape = { duration: 100, fps: 30, width: 1920, height: 1080, codec: "h264" };
  const portrait = { ...landscape, width: 1080, height: 1920 };
  for (const row of fixture.ranges) {
    const segment = mainTrack(row.candidate).find((each) => each.id === row.segment);
    assert.deepEqual(analysedRange(row.candidate, segment, 100), row.range, row.segment);
    assert.equal(neededAnalysis(row.candidate, segment, landscape), row.landscape, row.segment);
    assert.equal(neededAnalysis(row.candidate, segment, portrait), row.portrait, row.segment);
  }
});

test("the Words at hand are the backend's", () => {
  const words = asWords(fixture.words.words);
  const transcript = { language: "id", source: "whisper", words, segments: [] };
  assert.deepEqual(rows(transcriptWords(transcript, 3.0, 5.0, 100.0)), fixture.words.transcript);
  assert.deepEqual(rows(transcriptWords(transcript, 0.2, 1.0, 5.0)), fixture.words.edge);
  assert.deepEqual(rows(mediaSegmentWords(words, { id: "m", start: 2.0, end: 4.5, media: "a".repeat(32) })), fixture.words.media);
});

test("the phone reads scdet's cuts from its metadata file too, which keeps every cut of a long range", () => {
  const { start, duration } = fixture.scenes;
  const command = sceneCommand("/job/master.mp4", start, duration, ANALYSIS_TUNING, "/tmp/scenes-1/cuts.txt");
  assert.equal(command[command.indexOf("-vf") + 1], "scdet=threshold=10,metadata=mode=print:key=lavfi.scd.time:file=/tmp/scenes-1/cuts.txt");
  const printed = "frame:72   pts:36864   pts_time:2.4\nlavfi.scd.time=2.4\nframe:219   pts:112128   pts_time:7.30049\nlavfi.scd.time=7.30049\n";
  assert.deepEqual(scenesOf(printed, duration).map((scene) => [scene.start, scene.end]), [[0, 2.4], [2.4, 7.3], [7.3, 30]]);
});
