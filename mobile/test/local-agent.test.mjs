// The phone's Agent (src/local/agent) against the backend's own code (test/fixtures/agent.json, made
// by make_agent_fixture.py): the scoped server's instructions and tools, the system prompt, one
// scripted turn through each API adapter (the requests sent, the events yielded), the tools' calls
// (the routes asked, the results given) and the helpers in between.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { anthropicAdapter, chatAdapter, geminiAdapter, geminiSchema, lines } from "../src/local/agent/adapters.ts";
import { parsedUi, shown, turnText, validatedUi, withEvent } from "../src/local/agent/chat.ts";
import { argumentsOf, runApiTurn, toolSummary, trimmed } from "../src/local/agent/loop.ts";
import { systemPrompt } from "../src/local/agent/prompt.ts";
import { apiStatus, PROVIDERS, providerById, credentialFor } from "../src/local/agent/providers.ts";
import { ThreadStore } from "../src/local/agent/threads.ts";
import { callTool } from "../src/local/agent/tools.ts";
import { planView } from "../src/local/agent/views.ts";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/agent.json", import.meta.url), "utf8"));
const server = JSON.parse(readFileSync(new URL("../assets/backend/agent-server.json", import.meta.url), "utf8"));

// Python's JSON with each whole float written as an int, as the phone's JSON has them.
const asJs = (text) => text.replace(/(?<=[\s\[,:])(-?\d+)\.0(?=[,\s\]}]|$)/gm, "$1");

test("the tools and instructions the phone sends are the backend's scoped server's", () => {
  assert.deepEqual(server, fixture.server);
  assert.deepEqual(
    server.tools.map((tool) => tool.name),
    ["get_transcript", "get_candidate", "edit_candidate", "merge_candidate_items", "remove_candidate_items", "list_candidate_revisions",
      "restore_candidate_revision", "save_frame", "get_media_words", "list_presets", "apply_template", "list_assets", "add_asset",
      "generate_speech", "get_channel_profile", "show_ui"],
  );
});

test("the system prompt is the backend's, byte for byte", () => {
  assert.equal(systemPrompt(server.instructions, fixture.prompt.job_id, fixture.prompt.candidate), fixture.prompt.text);
});

test("the providers are listed as the backend lists them", () => {
  for (const { provider, none, saved, env } of fixture.providers) {
    assert.deepEqual(providerById(provider.id), provider);
    if (provider.kind !== "api") continue;
    assert.deepEqual(apiStatus(provider, null), none);
    assert.deepEqual(apiStatus(provider, { api_key: "k", base_url: null, model: "m1", source: "saved" }), saved);
    assert.deepEqual(apiStatus(provider, { api_key: "k", base_url: "https://b.example", model: null, source: "env" }), env);
  }
  assert.equal(PROVIDERS.length, fixture.providers.length);
});

test("a key is the saved one, else the phone's Settings', with the saved model and base URL", () => {
  const app = { gemini_api_key: "g", gemini_model: "gemini-custom", llm_api_key: "l", llm_base_url: "https://api.deepseek.com/v1", llm_model: "deepseek-chat" };
  assert.deepEqual(credentialFor({}, app, "gemini"), { api_key: "g", base_url: null, model: "gemini-custom", source: "env" });
  assert.deepEqual(credentialFor({ api_key: "s" }, app, "gemini"), { api_key: "s", base_url: null, model: "gemini-custom", source: "saved" });
  assert.deepEqual(credentialFor({ model: "chosen" }, app, "gemini").model, "chosen");
  assert.deepEqual(credentialFor({}, app, "deepseek"), { api_key: "l", base_url: null, model: null, source: "env" });
  assert.equal(credentialFor({}, app, "openai-compatible"), null);
  assert.equal(credentialFor({}, { ...app, llm_base_url: "https://llm.example/v1" }, "openai-compatible").base_url, "https://llm.example/v1");
  assert.equal(credentialFor({}, app, "anthropic"), null);
});

test("tool summaries, trimmed results and shown text are the backend's", () => {
  for (const { name, arguments: args, summary } of fixture.summaries) {
    assert.equal(toolSummary(name, argumentsOf({ id: "", name, arguments: args })), summary, args);
  }
  const texts = ["short", "a".repeat(12_000), "a".repeat(12_001), "é".repeat(7000), "x".repeat(4096), "x".repeat(4097)];
  fixture.trims.forEach((expected, i) => {
    const got = trimmed(texts[i]);
    assert.equal(got.length, expected.trimmed_length);
    assert.equal(got.slice(-200), expected.tail);
  });
  for (const expected of fixture.shows) {
    const text = texts.find((each) => each.length === expected.length && each.startsWith(expected.text));
    const got = shown(text, expected.tool);
    assert.equal(got.length, expected.shown_length);
    assert.equal(got.slice(-3), expected.tail);
  }
});

test("show_ui specs are taken and refused as the backend's models take them", () => {
  for (const { spec, output, parsed } of fixture.ui) {
    let got = null;
    try {
      got = JSON.stringify(validatedUi(spec));
    } catch {
      got = null;
    }
    assert.equal(got, output, JSON.stringify(spec));
    assert.deepEqual(parsedUi(JSON.stringify(spec)), output === null ? parsed : JSON.parse(output));
  }
});

test("a turn's events fold into the chat's parts as the backend folds them", () => {
  let parts = [];
  fixture.events.forEach((event, i) => {
    parts = withEvent(parts, event);
    assert.deepEqual(parts, fixture.folded[i]);
  });
  assert.equal(turnText({ parts }), fixture.turn_text);
});

test("Gemini's declarations are cleaned as the backend cleans them", () => {
  const schemas = server.tools.map((tool) => tool.inputSchema);
  fixture.schemas.slice(0, schemas.length).forEach((expected, i) => assert.deepEqual(geminiSchema(schemas[i]), expected));
  const recursive = {
    type: "object",
    $defs: { Node: { type: "object", properties: { child: { $ref: "#/$defs/Node" }, title: { type: "string" } }, additionalProperties: false } },
    properties: { root: { $ref: "#/$defs/Node", description: "beside" }, missing: { $ref: "#/$defs/Gone" }, properties: { type: "object" } },
  };
  assert.deepEqual(geminiSchema(recursive), fixture.schemas[schemas.length]);
});

test("the dry run's view of each fixture Preview Plan is the backend's", () => {
  const previews = JSON.parse(readFileSync(new URL("./fixtures/preview.json", import.meta.url), "utf8")).cases;
  for (const { name, view } of fixture.plan_views) {
    const preview = previews.find((each) => each.name === name).preview;
    assert.deepEqual(planView(preview, () => false, (picture) => `/api/jobs/job1/texts/${picture}`), view, name);
  }
});

// ---- The tools, called on the fixture Job with the backend's canned answers ----

function fakeHost(answers, requests) {
  const queues = Object.fromEntries(Object.entries(answers).map(([key, values]) => [key, [...values]]));
  return {
    async request(method, path, { json, params, headers }) {
      requests.push({ method, path: `/api${path}`, params: params ?? null, json: json ?? null, headers });
      const queue = queues[`${method} /api${path}`];
      if (!queue?.length) return { status: 599, body: { detail: `No canned answer for ${method} ${path}` }, text: "" };
      const [status, body] = queue.shift();
      return body === null ? { status, body: undefined, text: "boom" } : { status, body, text: JSON.stringify(body) };
    },
    newTitleStyle: () => fixture.default_text_style,
    copied: async () => new Set(),
    addMedia: async () => ({}),
    narration: async function* () {},
    sleep: async () => undefined,
    clock: () => 0,
  };
}

const SCOPE = { job_id: "job1", candidate_id: "c7", session_id: "s1", turn_id: "t1" };

test("each tool asks the routes the backend's asks and gives its result", async () => {
  for (const call of fixture.calls) {
    const requests = [];
    const scope = { ...SCOPE, job_id: call.args.job_id ?? "job1", candidate_id: call.args.candidate_id ?? "c7" };
    const got = await callTool(fakeHost(call.answers, requests), scope, call.tool, call.args);
    const label = `${call.tool} ${JSON.stringify(call.args).slice(0, 120)}`;
    assert.equal(got.ok, call.ok, `${label}: ${got.text}`);
    assert.equal(asJs(got.text), asJs(call.text), label);
    assert.deepEqual(
      requests.map(({ method, path, params }) => ({ method, path, params })),
      call.requests.map(({ method, path, params }) => ({ method, path, params })),
      label,
    );
    for (const request of requests) assert.deepEqual(request.headers, { "X-Edit-Source": "agent", "X-Edit-Tab": "agent:t1" });
    // The bodies a tool makes itself are the backend's; edit_candidate's changes go to the route as
    // given (its route fills in what the server's argument model fills in).
    if (call.tool !== "edit_candidate") {
      assert.deepEqual(requests.map((each) => each.json), call.requests.map((each) => each.json), label);
    } else if (call.args.changes.text_layers) {
      assert.deepEqual(requests[0].json.text_layers[0].style, call.requests[0].json.text_layers[0].style, label);
    }
  }
});

test("a call past its scope is refused as the scoped server refuses it", async () => {
  const host = fakeHost({}, []);
  assert.deepEqual(await callTool(host, SCOPE, "get_candidate", { job_id: "job2", candidate_id: "c7" }), { ok: false, text: "Refused: this Agent works on Job job1 only" });
  assert.deepEqual(await callTool(host, SCOPE, "apply_template", { job_id: "job1", candidate_ids: ["c7", "c1"], template_id: null }), {
    ok: false,
    text: "Refused: this Agent works on Candidate c7 only",
  });
  assert.deepEqual(await callTool(host, SCOPE, "add_asset", { kind: "font", path: "/x.ttf" }), {
    ok: false,
    text: "Refused: this Agent adds only media (a video, a song or an image) to the Media Library",
  });
});

// ---- One scripted turn through each adapter ----

const ADAPTERS = { deepseek: chatAdapter, "openai-compatible": chatAdapter, anthropic: anthropicAdapter, gemini: geminiAdapter };

test("each adapter sends the backend's requests and yields its events", async () => {
  for (const turn of fixture.turns) {
    const replies = [...turn.replies];
    const requests = [];
    const fetch = async (url, init) => {
      requests.push({ url, headers: Object.fromEntries(Object.entries(init.headers).map(([k, v]) => [k.toLowerCase(), v])), body: JSON.parse(init.body) });
      return new Response(replies.shift(), { status: 200, headers: { "content-type": "text/event-stream" } });
    };
    const provider = providerById(turn.provider);
    const calls = [];
    const tools = {
      list: () => server.tools,
      call: async (name, args) => {
        calls.push([name, args]);
        return name === "get_candidate" ? { ok: false, text: "Error executing tool get_candidate: No Job job1" } : { ok: true, text: "x".repeat(13_000) };
      },
    };
    const step = ADAPTERS[turn.provider]({ label: provider.label, apiKey: "sk-test", baseUrl: turn.base_url ?? provider.base_url, fetch });
    const input = {
      turn: "t1",
      model: turn.model,
      system: "You edit one Candidate.",
      history: [
        { kind: "message", role: "user", text: "Hi", images: [] },
        { kind: "message", role: "assistant", text: "Hello.", images: [] },
      ],
      prompt: "Set the hook",
      images: turn.images,
      tools,
    };
    const events = [];
    for await (const event of runApiTurn(input, step)) events.push(event);
    const label = `${turn.provider}${turn.images.length ? " with images" : ""}`;
    assert.deepEqual(events, turn.events, label);
    assert.deepEqual(calls, turn.calls, label);
    assert.equal(requests.length, turn.requests.length, label);
    requests.forEach((request, i) => {
      const expected = turn.requests[i];
      assert.equal(request.url, expected.url, label);
      for (const [name, value] of Object.entries(expected.headers)) if (name !== "accept") assert.equal(request.headers[name], value, `${label} ${name}`);
      const body = { ...request.body };
      assert.deepEqual(body.tools, fixture.declared[turn.provider], label);
      body.tools = "<tools>";
      assert.deepEqual(body, expected.body, label);
    });
  }
});

test("a streamed body is read line by line as it comes, a character cut between chunks kept whole", async () => {
  const bytes = new TextEncoder().encode('data: {"text": "é😀"}\r\n\ndata: [DONE]');
  const body = new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
      controller.close();
    },
  });
  const got = [];
  for await (const line of lines(new Response(body))) got.push(line);
  assert.deepEqual(got, ['data: {"text": "é😀"}', "", "data: [DONE]"]);
});

// ---- Agent Threads ----

function memoryDocs() {
  const files = new Map();
  return {
    files,
    read: (path) => files.get(path),
    write: (path, value) => files.set(path, JSON.parse(JSON.stringify(value))),
    remove: (path) => files.delete(path),
  };
}

test("Threads are made, titled by their first prompt, listed newest first, renamed and deleted", () => {
  const docs = memoryDocs();
  let now = Date.parse("2026-12-01T00:00:00Z");
  const threads = new ThreadStore(docs, () => new Date((now += 1000)));
  const first = threads.newest("c7");
  assert.equal(first.title, "New chat");
  assert.equal(threads.newest("c7").id, first.id);
  const second = threads.create("c7");
  assert.deepEqual(threads.list("c7").map((each) => each.id), [second.id, first.id]);
  const turn = { id: "t1", provider: "gemini", model: "m", prompt: "  Make the   hook\nshorter please ".repeat(5), attachments: [], context: "", parts: [], first_revision: 3, last_revision: 4, stop: "end_turn", started_at: "x" };
  threads.append("c7", first.id, turn);
  assert.equal(threads.list("c7")[0].id, first.id);
  assert.equal(threads.list("c7")[0].title, "Make the hook shorter please Make the hook shorter please Ma");
  assert.deepEqual(threads.transcript("c7", first.id), [turn]);
  assert.deepEqual(threads.findTurn("c7", "t1"), turn);
  assert.equal(threads.rename("c7", second.id, "Mine").title, "Mine");
  threads.remove("c7", first.id);
  assert.deepEqual(threads.list("c7").map((each) => each.id), [second.id]);
  assert.deepEqual(threads.transcript("c7", first.id), []);
  assert.throws(() => threads.rename("c7", "nope", "x"), /No Agent Thread/);
  assert.throws(() => threads.transcript("c7", "../x"), /No Agent Thread/);
});
