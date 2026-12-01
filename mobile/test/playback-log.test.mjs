import assert from "node:assert/strict";
import test from "node:test";

import { clearLog, formatLog, logEvent, logSize, trackWork } from "../src/ui/playbackLog.ts";

test("the log lists what happened, oldest first, under its header", () => {
  clearLog();
  logEvent("playing", "clip playing", new Date(2026, 11, 2, 9, 5, 7, 42).getTime());
  logEvent("STALL", "deck1 plays but its time hasn't moved for 1600 ms (status loading)", new Date(2026, 11, 2, 9, 5, 9, 700).getTime());
  const lines = formatLog(["AI Clipper playback log", "Phone: test"]).split("\n");
  assert.deepEqual(lines.slice(0, 3), ["AI Clipper playback log", "Phone: test", ""]);
  assert.match(lines[3], /^09:05:07\.042 playing\s+clip playing$/);
  assert.match(lines[4], /^09:05:09\.700 STALL\s+deck1 plays but/);
});

test("an empty log says so", () => {
  clearLog();
  assert.match(formatLog(["h"]), /\(nothing logged yet\)/);
});

test("the log keeps the last entries only", () => {
  clearLog();
  for (let i = 0; i < 700; i++) logEvent("tick", String(i));
  assert.equal(logSize(), 600);
  const text = formatLog([]);
  assert.ok(!/ tick\s+99\n/.test(text) && / tick\s+699\n/.test(text));
});

test("a piece of work is logged at its start and, once, at its end", () => {
  clearLog();
  const end = trackWork("ffmpeg source.mp4 -> clip.mp4");
  end();
  end();
  const text = formatLog([]);
  assert.equal((text.match(/work-start/g) ?? []).length, 1);
  assert.equal((text.match(/work-end/g) ?? []).length, 1);
  assert.match(text, /work-end\s+ffmpeg source\.mp4 -> clip\.mp4 \(\d+ ms\)/);
});
