import assert from "node:assert/strict";
import test from "node:test";

import { FreshenAborted, ytDlpFreshener } from "../src/local/stores/ytdlpFresh.ts";

// A yt-dlp whose update settles when the test says so.
function fake({ updated = null, fail = false } = {}) {
  const calls = { version: 0, update: 0 };
  let finish;
  const ytDlp = {
    version: async () => (calls.version++, { version: "2025.11.12", updated }),
    update: () => {
      calls.update++;
      return new Promise((resolve, reject) => {
        finish = () => (fail ? reject(new Error("offline")) : resolve("DONE"));
      });
    },
  };
  return { ytDlp, calls, finish: () => finish() };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("the bundled yt-dlp is updated once, and the Job is told", async () => {
  const { ytDlp, calls, finish } = fake();
  const freshener = ytDlpFreshener(ytDlp, () => {});
  let told = 0;
  const done = freshener.freshen(new AbortController().signal, () => told++);
  await tick();
  assert.equal(freshener.updating(), true);
  finish();
  await done;
  assert.equal(told, 1);
  assert.equal(calls.update, 1);
  assert.equal(freshener.updating(), false);
});

test("an already updated yt-dlp is left alone", async () => {
  const { ytDlp, calls } = fake({ updated: "2026.08.19" });
  const freshener = ytDlpFreshener(ytDlp, () => {});
  await freshener.freshen(new AbortController().signal, () => assert.fail("told"));
  assert.equal(calls.update, 0);
});

test("a failed update is told and the download goes on", async () => {
  const { ytDlp, finish } = fake({ fail: true });
  const warned = [];
  const freshener = ytDlpFreshener(ytDlp, (message) => warned.push(message));
  const done = freshener.freshen(new AbortController().signal, () => {});
  await tick();
  finish();
  await done;
  assert.equal(warned.length, 1);
  assert.equal(freshener.updating(), false);
});

test("a Stop ends the wait at once, and yt-dlp stays busy until the update is over", async () => {
  const { ytDlp, calls, finish } = fake();
  const freshener = ytDlpFreshener(ytDlp, () => {});
  const controller = new AbortController();
  const done = freshener.freshen(controller.signal, () => {});
  await tick();
  controller.abort();
  await assert.rejects(done, FreshenAborted);
  assert.equal(freshener.updating(), true);
  finish();
  await tick();
  assert.equal(freshener.updating(), false);
  assert.equal(calls.update, 1);
});

test("the next Job waits for the update a Stop left running instead of starting another", async () => {
  const { ytDlp, calls, finish } = fake();
  const freshener = ytDlpFreshener(ytDlp, () => {});
  const first = new AbortController();
  const stopped = freshener.freshen(first.signal, () => {});
  await tick();
  first.abort();
  await assert.rejects(stopped, FreshenAborted);
  const next = freshener.freshen(new AbortController().signal, () => assert.fail("told again"));
  await tick();
  finish();
  await next;
  assert.equal(calls.update, 1);
});

test("a Job already stopped doesn't start an update", async () => {
  const { ytDlp, calls } = fake();
  const freshener = ytDlpFreshener(ytDlp, () => {});
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(freshener.freshen(controller.signal, () => {}), FreshenAborted);
  assert.equal(calls.update, 0);
});
