import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { manualCandidate } from "../src/local/stores/candidates.ts";
import {
  geminiLlm,
  LlmError,
  openAiLlm,
  Overloaded,
  PacedLlm,
  parseDetail,
  parseScore,
  parseTime,
  QuotaExceeded,
  Stopped,
  TransientLlmError,
} from "../src/local/stores/llm.ts";
import { timestamp } from "../src/local/stores/prompts.ts";
import {
  cut,
  durationText,
  hook,
  keepReviewed,
  keptScores,
  kicker,
  matchRatio,
  quotaWait,
  retrying,
  scoresKey,
  select,
  SELECTION,
} from "../src/local/stores/selection.ts";

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const asyncSha256 = async (text) => sha256(text);
const noSleep = async () => undefined;
// `run()` without what Selection logs.
async function silenced(run) {
  const saved = [console.info, console.warn];
  console.info = console.warn = () => undefined;
  try {
    return await run();
  } finally {
    [console.info, console.warn] = saved;
  }
}

// A made-up episode run through the backend's Selection (test/fixtures/make_selection_fixture.py).
const fixture = JSON.parse(readFileSync(new URL("./fixtures/selection.json", import.meta.url), "utf8"));
const words = fixture.transcript.words.map(([text, start, end]) => ({
  text,
  start,
  end,
}));
const transcript = {
  language: fixture.transcript.language,
  source: "whisper",
  words,
  segments: fixture.transcript.segments.map(([first, last]) => ({
    text: words
      .slice(first, last + 1)
      .map((w) => w.text)
      .join(" "),
    start: words[first].start,
    end: words[last].end,
  })),
};

async function fixtureRun() {
  const scorePrompts = [];
  const detailPrompts = [];
  const llm = {
    async score(request) {
      assert.equal(request.temperature, 0.2);
      scorePrompts.push(request.prompt);
      return fixture.score_answers[scorePrompts.length - 1];
    },
    async detail(request) {
      assert.equal(request.temperature, 0.9);
      detailPrompts.push(request.prompt);
      return { clips: fixture.proposals };
    },
  };
  const progress = [];
  let id = 0;
  const selection = await select(llm, SELECTION, transcript, {
    duration: fixture.duration,
    minSecs: fixture.min_secs,
    maxSecs: fixture.max_secs,
    profile: fixture.profile,
    brief: fixture.brief,
    progress: (message, percent) => progress.push([message, percent]),
    sleep: noSleep,
    newId: () => `c${id++}`,
  });
  return { selection, scorePrompts, detailPrompts, progress };
}

test("the prompts are the backend's, byte for byte", async () => {
  const { scorePrompts, detailPrompts } = await silenced(fixtureRun);
  assert.equal(scorePrompts[0], fixture.first_score_prompt);
  assert.deepEqual(scorePrompts.map(sha256), fixture.score_prompts);
  assert.equal(detailPrompts.length, 1);
  assert.equal(sha256(detailPrompts[0]), fixture.detail_prompt);
});

test("Windows, scores, the shortlist and the Candidates are the backend's", async () => {
  const { selection, progress } = await silenced(fixtureRun);
  assert.equal(selection.target_count, fixture.target_count);
  assert.deepEqual(selection.windows, fixture.windows);
  assert.deepEqual(selection.shortlist, fixture.shortlist);
  assert.equal(selection.prompt_version, "v5");
  // Every field, in the backend's order, but the random id.
  const strip = (candidates) => candidates.map((candidate) => JSON.stringify({ ...candidate, id: "" }));
  assert.deepEqual(strip(selection.candidates), strip(fixture.candidates));
  const batches = fixture.score_prompts.length;
  assert.deepEqual(progress[0], [`Scoring ${fixture.windows.length} Windows (request 1 of ${batches})`, 0]);
  assert.deepEqual(progress.at(-1), [
    `Choosing ${fixture.target_count} Candidates from ${fixture.shortlist.length} shortlisted Windows`,
    (100 * batches) / (batches + 1),
  ]);
});

test("Score answers are kept under the backend's keys", async () => {
  const choice = {
    provider: "gemini",
    model: "gemini-3.8-flash",
    thinking: null,
  };
  const { scorePrompts } = await silenced(fixtureRun);
  const keys = await Promise.all(scorePrompts.map((prompt) => scoresKey(choice, { prompt, temperature: 0.2 }, asyncSha256)));
  assert.deepEqual(keys, fixture.score_keys);
});

test("a run resumed after an error sends only the Score batches it hasn't kept", async () => {
  let stored = {};
  const keeper = {
    load: () => structuredClone(stored),
    save: (answers) => (stored = structuredClone(answers)),
  };
  const choice = { provider: "gemini", model: "m", thinking: null };
  const sent = [];
  let checks = 0;
  const llm = {
    async score(request) {
      sent.push(request.prompt);
      return { windows: [{ id: request.prompt, reason: "r", score: 5 }] };
    },
    async detail() {
      return { clips: [] };
    },
  };
  const first = keptScores(llm, keeper, choice, asyncSha256, () => checks++);
  await first.score({ prompt: "a", temperature: 0.2 });
  await first.score({ prompt: "b", temperature: 0.2 });
  assert.equal(Object.keys(stored).length, 2);
  const again = keptScores(llm, keeper, choice, asyncSha256, () => checks++);
  assert.deepEqual(await again.score({ prompt: "a", temperature: 0.2 }), {
    windows: [{ id: "a", reason: "r", score: 5 }],
  });
  await again.score({ prompt: "c", temperature: 0.2 });
  assert.deepEqual(sent, ["a", "b", "c"]);
  assert.equal(checks, 3);
  // Another model asks again.
  await keptScores(llm, keeper, { ...choice, model: "n" }, asyncSha256).score({
    prompt: "a",
    temperature: 0.2,
  });
  assert.deepEqual(sent, ["a", "b", "c", "a"]);
});

test("times are read as the backend reads them", () => {
  assert.equal(parseTime("1:02:03.5"), 3723.5);
  assert.equal(parseTime(" 12:58 "), 778);
  assert.equal(parseTime("90"), 90);
  assert.equal(parseTime("3.25"), 3.25);
  assert.throws(() => parseTime("1m30"), /not a time: '1m30'/);
  assert.equal(timestamp(3599.9), "59:59");
  assert.equal(timestamp(3723.5), "1:02:03");
});

test("difflib's ratio of token lists", () => {
  assert.equal(matchRatio(["a", "b", "c", "d"], ["a", "x", "c", "d"]), 0.75);
  assert.equal(matchRatio("pas umur dua puluh gue bangkrut".split(" "), "umur dua puluh gue bangkrut total".split(" ")), 0.8333333333333334);
  assert.equal(matchRatio([], []), 1);
  assert.equal(matchRatio(["a", "a", "a", "b"], ["a", "b", "a", "a"]), 0.5);
  assert.equal(matchRatio(["x", "y"], ["p", "q"]), 0);
});

test("hooks, Kickers and cuts as the backend keeps them", () => {
  assert.equal(cut("aa *bb cc* dd", 8), "aa bb");
  assert.equal(hook("🔥 Semua *kata* 🔥"), "Semua *kata*");
  assert.equal(hook("*semua kata*"), "semua kata");
  assert.equal(kicker("WOW", "x"), "");
  assert.equal(kicker("Plot twist", "plot"), "Plot twist");
  assert.equal(kicker("rugi", "Gue pernah *rugi 500 juta*"), "");
});

test("answers that don't fit the schema are worth retrying, and say where", () => {
  assert.deepEqual(parseScore('{"windows": [{"id": "w001", "reason": "r", "score": 7.0}], "extra": 1}', "Gemini"), {
    windows: [{ id: "w001", reason: "r", score: 7 }],
  });
  const misfit = (text, message) =>
    assert.throws(
      () => parseScore(text, "Gemini"),
      (error) => error instanceof TransientLlmError && error.message === message,
    );
  misfit(
    '{"windows": [{"id": "w001", "reason": "r", "score": 101}]}',
    "Gemini's answer didn't fit the ScoreResponse schema (windows.0.score: Input should be less than or equal to 100)",
  );
  misfit('{"windows": [{"id": "w001", "score": 1}]}', "Gemini's answer didn't fit the ScoreResponse schema (windows.0.reason: Field required)");
  misfit("", "Gemini's answer didn't fit the ScoreResponse schema (: Invalid JSON: Unexpected end of JSON input)");
  const clip = { ...fixture.proposals[0] };
  delete clip.topic;
  delete clip.hook_kicker;
  const read = parseDetail(JSON.stringify({ clips: [clip] }), "DeepSeek").clips[0];
  assert.equal(read.topic, "");
  assert.equal(read.hook_kicker, "");
  assert.deepEqual(Object.keys(read), Object.keys(fixture.proposals[0]));
  assert.throws(
    () => parseDetail(JSON.stringify({ clips: [{ ...clip, start: "soon" }] }), "DeepSeek"),
    /DeepSeek's answer didn't fit the DetailResponse schema \(clips\.0\.start: Value error, not a time: 'soon'\)/,
  );
});

test("transient errors are retried with backoff; an overload that outlasts them is thrown as it came", async () => {
  const waits = [];
  const told = [];
  const sleep = async (secs) => void waits.push(secs);
  let calls = 0;
  const flaky = async () => {
    calls += 1;
    if (calls < 3) throw new TransientLlmError("Gemini is unavailable. 500");
    return "ok";
  };
  const progress = (message) => told.push(message);
  await silenced(async () => {
    assert.equal(await retrying(flaky, { prompt: "", temperature: 0 }, SELECTION, progress, sleep), "ok");
    assert.deepEqual(waits, [2, 4]);
    assert.equal(told[0], "Retrying in 2 s: Gemini is unavailable. 500");
    await assert.rejects(
      retrying(async () => Promise.reject(new TransientLlmError("bad")), { prompt: "", temperature: 0 }, SELECTION, progress, sleep),
      (error) => error.message === "Gave up after 5 attempts: bad",
    );
    await assert.rejects(
      retrying(async () => Promise.reject(new Overloaded("busy")), { prompt: "", temperature: 0 }, SELECTION, progress, sleep),
      Overloaded,
    );
    calls = 0;
    await assert.rejects(
      retrying(async () => (calls++, Promise.reject(new QuotaExceeded("quota"))), { prompt: "", temperature: 0 }, SELECTION, progress, sleep),
      QuotaExceeded,
    );
    assert.equal(calls, 1);
  });
});

test("a used-up quota waits as long as it suggests, else twice as long each time, and gives up after a day", async () => {
  const now = new Date("2026-12-01T10:00:00Z");
  const first = quotaWait(null, 2, new QuotaExceeded("Gemini's quota is used up", 30), "Gemini", now);
  assert.equal(first.quota.errors, 1);
  assert.equal(first.quota.scored, 2);
  assert.equal(first.quota.retry_at, "2026-12-01T10:00:32.000Z");
  assert.match(first.message, /^Trying again at \d\d:\d\d:\d\d \(in 32 s\)\. Gemini's quota is used up$/);
  const second = quotaWait(first.quota, 2, new Overloaded("Gemini is busy."), "Gemini", new Date("2026-12-01T10:01:00Z"));
  assert.equal(second.quota.since, first.quota.since);
  assert.equal(second.quota.retry_at, "2026-12-01T10:03:00.000Z");
  assert.match(second.message, /\(in 2 min\)/);
  // A Score batch answered since starts a new run.
  assert.equal(quotaWait(second.quota, 3, new Overloaded("busy"), "Gemini", now).quota.errors, 1);
  const late = await silenced(async () => quotaWait(second.quota, 2, new QuotaExceeded("used up"), "Gemini", new Date("2026-12-02T10:00:00Z")));
  assert.deepEqual(late, {
    error: "Gave up after waiting 24 h for Gemini's quota. used up",
  });
  assert.equal(durationText(62), "1.03 min");
  assert.equal(durationText(3599), "60 min");
});

const settings = {
  llm_provider: "gemini",
  gemini_model: "gemini-3.8-flash",
  gemini_api_key: "KEY",
  llm_base_url: "https://api.deepseek.com/",
  llm_model: "deepseek-flash",
  llm_api_key: "SECRET",
  llm_thinking: true,
};

function fakeFetch(status, body, headers = {}) {
  const sent = [];
  const fetch = async (url, init) => {
    sent.push({ url, init, body: JSON.parse(init.body) });
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers });
  };
  return { fetch, sent };
}

test("Gemini is asked as google-genai asks it, the key in a header", async () => {
  const answer = {
    candidates: [
      {
        finishReason: "STOP",
        content: {
          parts: [{ text: "thinking…", thought: true }, { text: '{"windows": []}' }],
        },
      },
    ],
  };
  const { fetch, sent } = fakeFetch(200, answer);
  assert.deepEqual(
    await geminiLlm(settings, fetch).score({
      prompt: "hello ✓",
      temperature: 0.2,
    }),
    { windows: [] },
  );
  const [request] = sent;
  assert.equal(request.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent");
  assert.equal(request.init.headers["x-goog-api-key"], "KEY");
  assert.ok(!request.url.includes("KEY"));
  assert.deepEqual(request.body.contents, [{ parts: [{ text: "hello ✓" }], role: "user" }]);
  assert.equal(request.body.generationConfig.temperature, 0.2);
  assert.equal(request.body.generationConfig.responseMimeType, "application/json");
  assert.equal(request.body.generationConfig.responseJsonSchema.title, "ScoreResponse");
});

test("Gemini's errors are sorted as the backend sorts them", async () => {
  const quota = {
    error: {
      code: 429,
      status: "RESOURCE_EXHAUSTED",
      message: "Quota exceeded",
      details: [
        {
          "@type": "type.googleapis.com/google.rpc.RetryInfo",
          retryDelay: "32s",
        },
      ],
    },
  };
  const ask = (status, body, key = "KEY") =>
    geminiLlm({ ...settings, gemini_api_key: key }, fakeFetch(status, body).fetch).score({ prompt: "p", temperature: 0.2 });
  await assert.rejects(
    ask(429, quota),
    (error) =>
      error instanceof QuotaExceeded &&
      error.retryAfter === 32 &&
      error.message === "Gemini's quota is used up; try again later. 429 RESOURCE_EXHAUSTED: Quota exceeded",
  );
  await assert.rejects(ask(503, { error: { status: "UNAVAILABLE", message: "overloaded" } }), Overloaded);
  await assert.rejects(
    ask(500, { error: { status: "INTERNAL", message: "x" } }),
    (error) => error instanceof TransientLlmError && !(error instanceof Overloaded),
  );
  await assert.rejects(
    ask(400, {
      error: { status: "INVALID_ARGUMENT", message: "API key not valid" },
    }),
    (error) => error.constructor === LlmError && /rejected the request/.test(error.message),
  );
  await assert.rejects(ask(200, { promptFeedback: { blockReason: "SAFETY" } }), /Gemini refused to answer \(SAFETY\)/);
  await assert.rejects(ask(200, {}), TransientLlmError);
  await assert.rejects(ask(200, {}, null), /GEMINI_API_KEY is not set: .*Pengaturan/);
  const unreachable = async () => Promise.reject(new TypeError("Network request failed"));
  await assert.rejects(geminiLlm(settings, unreachable).score({ prompt: "p", temperature: 0 }), /Couldn't reach Gemini: Network request failed/);
});

test("stopping cuts a request short", async () => {
  const controller = new AbortController();
  const hanging = (_, init) =>
    new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" }))));
  const asked = geminiLlm(settings, hanging, controller.signal).detail({
    prompt: "p",
    temperature: 0.9,
  });
  controller.abort();
  await assert.rejects(asked, Stopped);
});

test("an OpenAI-compatible API is asked in JSON mode, DeepSeek with its thinking", async () => {
  const { fetch, sent } = fakeFetch(200, {
    choices: [{ message: { content: '{"windows": []}' }, finish_reason: "stop" }],
  });
  const openai = { ...settings, llm_provider: "openai" };
  await openAiLlm(openai, fetch).score({ prompt: "p", temperature: 0.2 });
  const [request] = sent;
  assert.equal(request.url, "https://api.deepseek.com/chat/completions");
  assert.equal(request.init.headers.Authorization, "Bearer SECRET");
  assert.deepEqual(request.body.thinking, { type: "enabled" });
  assert.equal(request.body.max_tokens, 65536);
  assert.deepEqual(request.body.response_format, { type: "json_object" });
  assert.match(request.body.messages[0].content, /^Answer with one JSON object, and nothing else, that fits this JSON schema:\n\{"\$defs": \{"WindowScore"/);
  assert.deepEqual(request.body.messages[1], { role: "user", content: "p" });
  const other = fakeFetch(200, {
    choices: [{ message: { content: '{"windows": []}' }, finish_reason: "stop" }],
  });
  await openAiLlm({ ...openai, llm_base_url: "https://example.com/v1" }, other.fetch).score({ prompt: "p", temperature: 0.2 });
  assert.equal(other.sent[0].body.thinking, undefined);
  assert.equal(other.sent[0].body.max_tokens, 16384);
  await assert.rejects(
    openAiLlm(openai, fakeFetch(401, { error: { message: "no" } }).fetch).score({ prompt: "p", temperature: 0 }),
    /DeepSeek rejected the API key \(401 Unauthorized\)/,
  );
  await assert.rejects(
    openAiLlm(openai, fakeFetch(429, "slow down", { "retry-after": "7" }).fetch).score({ prompt: "p", temperature: 0 }),
    (error) => error instanceof QuotaExceeded && error.retryAfter === 7,
  );
});

test("requests are started at least the interval apart", async () => {
  let now = 100;
  const paced = new PacedLlm(() => now);
  const llm = {
    score: async () => ({ windows: [] }),
    detail: async () => ({ clips: [] }),
  };
  const wrapped = paced.wrap(llm, 0.05);
  await wrapped.score({ prompt: "", temperature: 0 });
  const began = Date.now();
  await wrapped.detail({ prompt: "", temperature: 0 });
  assert.ok(Date.now() - began >= 40);
  now = 200;
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(paced.wrap(llm, 60, controller.signal).score({ prompt: "", temperature: 0 }), Stopped);
});

test("a new run keeps the owner's review work and leaves out what shares its Words", () => {
  const ai = (id, start, end, score) => ({
    ...manualCandidate(id, start, end),
    origin: "ai",
    predicted_score: score,
  });
  const previous = [ai("old1", 10, 20, 90), { ...ai("old2", 30, 40, 80), selected: true }, manualCandidate("man", 50, 60)];
  const fresh = [ai("new1", 35, 45, 95), ai("new2", 11, 19, 70), ai("new3", 60.2, 70, 60)];
  const words = [10, 11, 12, 30, 35, 41, 50, 55, 60.5].map((start) => ({
    text: "w",
    start,
    end: start + 0.3,
  }));
  const kept = keepReviewed(previous, fresh, {
    language: "id",
    source: "whisper",
    words,
    segments: [],
  });
  assert.deepEqual(
    kept.map((candidate) => candidate.id),
    ["old2", "new2", "new3", "man"],
  );
});
