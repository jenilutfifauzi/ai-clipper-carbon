import assert from "node:assert/strict";
import test from "node:test";

import { firstSentence, jobWork, shownOf, STOP_DELAY_MS, UPDATE_MS, WorkTracker } from "../src/local/native/workTracker.ts";

// A stand-in for modules/work-service: what it was told, in order.
function fakeNative({ refuse = false } = {}) {
  const calls = [];
  return {
    calls,
    refuse,
    start(title, text, percent) {
      calls.push(["start", title, text, percent]);
      return !this.refuse;
    },
    update(title, text, percent) {
      calls.push(["update", title, text, percent]);
    },
    stop() {
      calls.push(["stop"]);
    },
  };
}

// Timers the test moves on by hand.
function fakeTimers() {
  let now = 0;
  let next = 1;
  const pending = new Map();
  return {
    pending,
    now: () => now,
    set(run, ms) {
      const id = next++;
      pending.set(id, { at: now + ms, run });
      return id;
    },
    clear(id) {
      pending.delete(id);
    },
    advance(ms) {
      const until = now + ms;
      for (;;) {
        const due = [...pending.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        pending.delete(due[0]);
        now = due[1].at;
        due[1].run();
      }
      now = until;
    },
  };
}

test("one service for overlapping Works, stopped a moment after the last ends", () => {
  const native = fakeNative();
  const timers = fakeTimers();
  const tracker = new WorkTracker(native, timers);
  const render = tracker.begin("render", "Rendering");
  const matte = tracker.begin("matte", "Removing the background");
  assert.equal(tracker.active, 2);
  assert.deepEqual(native.calls[0], ["start", "Rendering", null, null]);
  assert.equal(native.calls.filter(([name]) => name === "start").length, 1);
  matte.end();
  matte.end(); // a second end does nothing
  assert.equal(tracker.active, 1);
  render.end();
  assert.equal(tracker.active, 0);
  timers.advance(STOP_DELAY_MS - 1);
  assert.ok(!native.calls.some(([name]) => name === "stop"));
  timers.advance(1);
  assert.deepEqual(native.calls.at(-1), ["stop"]);
});

test("a Work begun soon after the last ended keeps the service (the Worker's next Job)", () => {
  const native = fakeNative();
  const timers = fakeTimers();
  const tracker = new WorkTracker(native, timers);
  tracker.begin("job-a", "Transcribing").end();
  timers.advance(STOP_DELAY_MS / 2);
  const next = tracker.begin("job-b", "Analyzing");
  timers.advance(STOP_DELAY_MS * 2);
  assert.ok(!native.calls.some(([name]) => name === "stop"));
  assert.equal(native.calls.filter(([name]) => name === "start").length, 1);
  timers.advance(UPDATE_MS);
  assert.deepEqual(native.calls.at(-1), ["update", "Analyzing", null, null]);
  next.end();
  timers.advance(STOP_DELAY_MS);
  assert.deepEqual(native.calls.at(-1), ["stop"]);
  // And a Work after the stop starts it again.
  tracker.begin("job-c", "Downloading");
  assert.deepEqual(native.calls.at(-1), ["start", "Downloading", null, null]);
});

test("progress is shown at most once a second, the latest at the end of the wait", () => {
  const native = fakeNative();
  const timers = fakeTimers();
  const tracker = new WorkTracker(native, timers);
  const work = tracker.begin("whisper", "Transcribing");
  for (let i = 1; i <= 50; i++) {
    timers.advance(10);
    work.progress(i / 100);
  }
  // Within the first second: none sent yet, one waiting.
  assert.equal(native.calls.length, 1);
  timers.advance(UPDATE_MS);
  assert.deepEqual(native.calls.slice(1), [["update", "Transcribing · 50%", null, 50]]);
  // Nothing new: nothing sent.
  work.progress(0.5004);
  timers.advance(UPDATE_MS * 3);
  assert.equal(native.calls.length, 2);
  // Past the wait: sent at once.
  work.progress(0.61, "Chunk 3");
  assert.deepEqual(native.calls.at(-1), ["update", "Transcribing · 61%", "Chunk 3", 61]);
  // Text is kept when progress leaves it out.
  timers.advance(UPDATE_MS);
  work.progress(0.7);
  assert.deepEqual(native.calls.at(-1), ["update", "Transcribing · 70%", "Chunk 3", 70]);
});

test("the notification shows the last Work begun that isn't idle", () => {
  const native = fakeNative();
  const timers = fakeTimers();
  const tracker = new WorkTracker(native, timers);
  const render = tracker.begin("render", "Rendering", 0.1);
  const whisper = tracker.begin("whisper", "Transcribing", 0.2);
  timers.advance(UPDATE_MS);
  assert.deepEqual(native.calls.at(-1), ["update", "Transcribing · 20%", null, 20]);
  // The render's progress isn't shown while Whisper's is.
  render.progress(0.3);
  timers.advance(UPDATE_MS);
  assert.deepEqual(native.calls.at(-1), ["update", "Transcribing · 20%", null, 20]);
  // Whisper idle between steps: the render shows.
  whisper.idle();
  timers.advance(UPDATE_MS);
  assert.deepEqual(native.calls.at(-1), ["update", "Rendering · 30%", null, 30]);
  whisper.update({ title: "Downloading the Whisper model", fraction: 0.5 });
  timers.advance(UPDATE_MS);
  assert.deepEqual(native.calls.at(-1), ["update", "Downloading the Whisper model · 50%", null, 50]);
  whisper.end();
  timers.advance(UPDATE_MS);
  assert.deepEqual(native.calls.at(-1), ["update", "Rendering · 30%", null, 30]);
  // Every Work idle: the last begun is shown.
  render.idle();
  timers.advance(UPDATE_MS);
  assert.deepEqual(native.calls.at(-1), ["update", "Rendering · 30%", null, 30]);
});

test("a refused start is tried again with the next Work, not with each update; a timeout likewise", () => {
  const native = fakeNative({ refuse: true });
  const timers = fakeTimers();
  const tracker = new WorkTracker(native, timers);
  const first = tracker.begin("a", "Rendering");
  first.progress(0.5);
  timers.advance(UPDATE_MS * 2);
  first.progress(0.6);
  assert.equal(native.calls.length, 1);
  native.refuse = false;
  const second = tracker.begin("b", "Narrating");
  assert.deepEqual(native.calls.at(-1), ["start", "Narrating", null, null]);
  tracker.serviceStopped();
  second.progress(0.2);
  timers.advance(UPDATE_MS * 2);
  assert.equal(native.calls.length, 2);
  tracker.begin("c", "Analyzing");
  assert.deepEqual(native.calls.at(-1), ["start", "Analyzing", null, null]);
});

test("refresh sends what is shown again; nothing without the native module", () => {
  const native = fakeNative();
  const timers = fakeTimers();
  const tracker = new WorkTracker(native, timers);
  const work = tracker.begin("a", "Rendering", 0.25);
  timers.advance(UPDATE_MS);
  tracker.refresh();
  assert.deepEqual(native.calls.at(-1), ["update", "Rendering · 25%", null, 25]);
  work.end();

  let begun = 0;
  const none = new WorkTracker(null, timers, () => begun++);
  const handle = none.begin("a", "Rendering");
  handle.progress(0.5);
  handle.end();
  timers.advance(STOP_DELAY_MS);
  assert.equal(begun, 1);
});

test("what a Job's stage shows", () => {
  assert.deepEqual(shownOf({ title: "Transcribing", fraction: 0.425, text: null }), { title: "Transcribing · 42%", text: null, percent: 42 });
  assert.deepEqual(shownOf({ title: "Rendering", fraction: 1.7, text: "x" }), { title: "Rendering · 100%", text: "x", percent: 100 });
  assert.deepEqual(shownOf({ title: "Analyzing", fraction: null, text: null }), { title: "Analyzing", text: null, percent: null });
  assert.deepEqual(jobWork({ status: "transcribing", progress: 42.3, message: "Downloading the Whisper model, the first time only: 12 of 190 MB." }), {
    title: "Transcribing",
    fraction: 0.423,
    text: "Downloading the Whisper model, the first time only: 12 of 190 MB.",
  });
  assert.equal(
    jobWork({ status: "transcribing", progress: 0, message: "Transcribing the whole episode on the phone (no captions). Keep the app open until it's done." }).text,
    "Transcribing the whole episode on the phone (no captions).",
  );
  assert.deepEqual(jobWork({ status: "analyzing", progress: null, message: null }), { title: "Analyzing", fraction: null, text: null });
  assert.equal(jobWork({ status: "rendering", progress: 5, message: "Rendering clip 1 of 3: The 3.5% rule" }).text, "Rendering clip 1 of 3: The 3.5% rule");
  for (const status of ["queued", "waiting_quota", "review", "stopped", "error"]) assert.equal(jobWork({ status, progress: 10, message: "x" }), null);
  assert.equal(firstSentence("a".repeat(200)).length, 120);
});
