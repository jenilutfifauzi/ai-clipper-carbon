"""Writes agent.json beside it, for test/local-agent.test.mjs to check the phone's Agent (src/local/agent)
against the backend's own code: the scoped MCP server's instructions and tools (which
assets/backend/agent-server.json must equal), the system prompt of a fixture Candidate, one scripted
Agent Turn through each API adapter (the requests each sends, the events it yields), the tools' calls
on a fixture Job (the API requests each makes and the result it gives), and the pure helpers (tool
summaries, trimming, the chat's parts, show_ui specs, Gemini's schemas, the dry run's view).

Run from backend/: uv run python ../mobile/test/fixtures/make_agent_fixture.py
"""

import asyncio
import json
from collections import defaultdict
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import httpx2
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, PlainTextResponse, Response
from fastapi.sse import ServerSentEvent
from mcp_types import CallToolResult, ListToolsResult, TextContent
from pydantic import TypeAdapter

import app.mcp_server as mcp_server
from app.agent.api_gemini import gemini_schema
from app.agent.api_loop import arguments, tool_summary, trimmed, ToolCall
from app.agent.attachments import ImageInput
from app.agent.credentials import Credential
from app.agent.driver import ChatMessage, TurnContext
from app.agent.events import AgentEvent, ToolFinished, ToolStarted, TextDelta, ThoughtDelta, shown
from app.agent.prompt import system_prompt
from app.agent.providers import PROVIDERS, api_status, provider_by_id
from app.agent.scope import ScopeRegistry
from app.agent.sessions import driver_for
from app.agent.transcript_store import turn_text, with_event, TranscriptTurn
from app.agent.ui_spec import UI_SPEC, parsed
from app.candidates import Candidate
from app.mcp_server import build_mcp, _plan_view
from app.text_presets import builtin_text_presets

HERE = Path(__file__).parent
OUT = HERE / "agent.json"
CANDIDATE = TypeAdapter(Candidate)
EVENT = TypeAdapter(AgentEvent)
PREVIEW = json.loads((HERE / "preview.json").read_text())


# ---- The scoped server ----

scoped = build_mcp(SimpleNamespace(state=SimpleNamespace(agent_scopes=ScopeRegistry())), scoped=True)
tools = asyncio.run(scoped.list_tools())
server = {
    "instructions": scoped.instructions,
    "tools": [{"name": tool.name, "description": tool.description, "inputSchema": tool.input_schema} for tool in tools],
}

# ---- A fixture Job ----

transcript = PREVIEW["transcript"]
words = transcript["words"]
lines = [words[i : i + 6] for i in range(0, len(words), 6)]
transcript = transcript | {
    "segments": [{"text": " ".join(w["text"] for w in line), "start": line[0]["start"], "end": line[-1]["end"]} for line in lines]
}
cases = {case["name"]: case for case in PREVIEW["cases"]}
base = cases["music and overlays"]["candidate"]
candidate = base | {
    "id": "c7",
    "revision": 3,
    "title": "Dengar ini dulu",
    "word_edits": [{"at": 2.2, "media": None, "text": "JADI", "emphasis": False, "break_before": False, "template": "t1"}],
}
# A Text Layer and a Shape saved before, through the backend's own model.
candidate = CANDIDATE.dump_python(
    CANDIDATE.validate_python(
        candidate
        | {
            "text_layers": [{"id": "t1", "text": "Judul", "start": 0.0, "secs": 3.0, "template": "t1"}],
            "shapes": [{"id": "sh1", "start": 1.0, "secs": 2.0, "style": {"kind": "rectangle", "fill": "#ff0000", "stroke_width": 0}}],
        }
    ),
    mode="json",
)
other = cases["plain"]["candidate"] | {"id": "c1"}
job = {"id": "job1", "status": "review", "transcript": transcript, "candidates": [other, candidate]}
templates = [{"id": "t1", "name": "Intro"}]
newer = candidate | {"revision": 4, "hook_text": "Dengar ini (owner)"}
saved = candidate | {"revision": 4}
presets = [
    {"id": "default", "name": "Default", "builtin": True, "caption": {"size": 70}},
    {"id": "p1", "name": "Mine", "builtin": False, "caption": {"size": 60}},
]
text_presets = [
    {"id": "text", "name": "Text", "category": "Basic", "builtin": True, "default": True, "sample": "Aa", "style": {"size": 64}},
    {"id": "x1", "name": "Mine", "category": "Mine", "builtin": False, "default": False, "sample": "Aa", "style": {"size": 40}},
]
template = {
    "id": "t1", "name": "Intro", "created_at": "2026-11-01T00:00:00Z", "updated_at": "2026-11-02T00:00:00Z",
    "intro": {"secs": 1.5}, "outro": {"secs": 0.0},
    "layers": {"text_layers": [{"item": {"id": "t1", "text": "{title}", "start": 0.0, "secs": 3.0}, "anchor": {"kind": "start", "start": 0.0, "end": 3.0}}],
               "music": [{"item": {"id": "m9", "start": 0.0, "secs": 10.0}, "anchor": {"kind": "span", "start": 0.0, "end": -1.0}}]},
    "preset_id": "default", "layout": None, "kicker": None, "default": True,
}
face = {"id": "f1", "label": "Inter Bold", "typographic_family": "Inter", "weight": 700, "italic": False, "bundled": True,
        "restricted": False, "copyright": "", "licence": "OFL", "licence_url": "", "url": "/api/fonts/f1", "ascent": 0.9}
look = {"id": "l1", "name": "Warm", "category": "Film", "adjust": {"temperature": 7000}, "has_table": False, "fit": [1, 2]}
voices = {"engines": [{"id": "kokoro", "label": "Kokoro", "ready": True, "voices": [{"id": "af", "name": "Af"}]},
                      {"id": "openai", "label": "OpenAI", "ready": False, "voices": []}], "default": {"engine": "kokoro", "voice": "af"}}
media_words = {"media_id": "b" * 32, "language": "id", "status": "ready", "error": None,
               "words": [{"text": "halo", "start": 0.123456, "end": 0.5}, {"text": "semua", "start": 0.61, "end": 1.0}]}
plan_case = cases["cut"]
preview_answer = plan_case["preview"]

# Each case: a tool call, and the API's answers by (method, path), in order.
CALLS: list[dict[str, Any]] = [
    {"tool": "get_candidate", "args": {"job_id": "job1", "candidate_id": "c7"},
     "answers": {"GET /api/jobs/job1": [job], "GET /api/templates": [templates]}},
    {"tool": "get_candidate", "args": {"job_id": "job1", "candidate_id": "nope"}, "answers": {"GET /api/jobs/job1": [job]}},
    {"tool": "get_candidate", "args": {"job_id": "job2", "candidate_id": "c7"},
     "answers": {"GET /api/jobs/job2": [(404, {"detail": "No Job job2"})]}},
    {"tool": "get_transcript", "args": {"job_id": "job1"}, "answers": {"GET /api/jobs/job1": [job]}},
    {"tool": "get_transcript", "args": {"job_id": "job1", "start": 4.1, "end": 9.3, "words": True}, "answers": {"GET /api/jobs/job1": [job]}},
    {"tool": "get_transcript", "args": {"job_id": "job1", "start": 30}, "answers": {"GET /api/jobs/job1": [job]}},
    {"tool": "get_transcript", "args": {"job_id": "job1"}, "answers": {"GET /api/jobs/job1": [job | {"transcript": None, "status": "transcribing"}]}},
    {"tool": "edit_candidate", "args": {"job_id": "job1", "candidate_id": "c7", "changes": {"hook_text": "Baru", "revision": 3}},
     "answers": {"PATCH /api/jobs/job1/candidates/c7": [saved]}},
    {"tool": "edit_candidate", "args": {"job_id": "job1", "candidate_id": "c7", "changes": {"text_layers": [{"id": "n1", "text": "Hai", "start": 1, "secs": 2, "style": {"size": 90}}]}},
     "answers": {"PATCH /api/jobs/job1/candidates/c7": [saved]}},
    {"tool": "edit_candidate", "args": {"job_id": "job1", "candidate_id": "c7", "changes": {"start": 2.0}},
     "answers": {"PATCH /api/jobs/job1/candidates/c7": [(422, {"detail": [{"type": "value_error", "loc": ["body", "start"], "msg": "Value error, too short", "input": 2.0}]})]}},
    {"tool": "edit_candidate", "args": {"job_id": "job1", "candidate_id": "c7", "changes": {"hook_text": "Lama", "revision": 2}},
     "answers": {"PATCH /api/jobs/job1/candidates/c7": [(409, {"detail": {"message": "Candidate c7 is at Revision 3", "candidate": {"id": "c7", "revision": 3}}})]}},
    {"tool": "edit_candidate", "args": {"job_id": "job1", "candidate_id": "c4", "changes": {"hook_text": "Plan"}, "dry_run": True},
     "answers": {"POST /api/jobs/job1/candidates/c4/preview-plan": [preview_answer]}},
    {"tool": "merge_candidate_items", "args": {
        "job_id": "job1", "candidate_id": "c7",
        "text_layers": [{"id": "t1", "text": "Judul baru"}, {"id": "t2", "text": "Kedua", "start": 4, "secs": 1}],
        "shapes": [{"id": "sh1", "style": {"kind": "arrow"}}],
        "music": [{"id": "m1", "volume": 0.3}],
        "word_edits": [{"at": 1.2, "text": "SATU"}, {"at": 2.2, "media": None, "break_before": True}],
        "overlays": [{"id": "o1", "transform": {"scale": 0.6}}],
        "style_overrides": {"caption": {"size": 80}},
        "grade": {"adjust": {"exposure": 0.5}},
     },
     "answers": {"GET /api/jobs/job1": [job], "PATCH /api/jobs/job1/candidates/c7": [(409, {"detail": {"message": "Candidate c7 is at Revision 4", "candidate": newer}}), saved]}},
    {"tool": "remove_candidate_items", "args": {"job_id": "job1", "candidate_id": "c7", "kind": "music", "keys": ["m2"]},
     "answers": {"GET /api/jobs/job1": [job], "PATCH /api/jobs/job1/candidates/c7": [saved]}},
    {"tool": "remove_candidate_items", "args": {"job_id": "job1", "candidate_id": "c7", "kind": "word_edits", "keys": [{"at": 2.205, "media": None}]},
     "answers": {"GET /api/jobs/job1": [job], "PATCH /api/jobs/job1/candidates/c7": [saved]}},
    {"tool": "remove_candidate_items", "args": {"job_id": "job1", "candidate_id": "c7", "kind": "word_edits", "keys": [9.5]},
     "answers": {"GET /api/jobs/job1": [job]}},
    {"tool": "remove_candidate_items", "args": {"job_id": "job1", "candidate_id": "c7", "kind": "style_overrides", "keys": ["caption.size"]},
     "answers": {"GET /api/jobs/job1": [job | {"candidates": [other, candidate | {"style_overrides": {"caption": {"size": 80, "colour": "#fff"}, "hook": {}, "watermark": {}}}]}],
                 "PATCH /api/jobs/job1/candidates/c7": [saved]}},
    {"tool": "list_candidate_revisions", "args": {"job_id": "job1", "candidate_id": "c7"},
     "answers": {"GET /api/jobs/job1/candidates/c7/revisions": [{"revisions": [{"revision": 3, "source": "agent", "parts": ["Hook"], "at": "2026-12-01T00:00:00Z"}]}]}},
    {"tool": "restore_candidate_revision", "args": {"job_id": "job1", "candidate_id": "c7", "restore": 2},
     "answers": {"POST /api/jobs/job1/candidates/c7/revisions/2/restore": [saved]}},
    {"tool": "restore_candidate_revision", "args": {"job_id": "job1", "candidate_id": "c7", "restore": 2, "revision": 3},
     "answers": {"POST /api/jobs/job1/candidates/c7/revisions/2/restore": [saved]}},
    {"tool": "save_frame", "args": {"job_id": "job1", "candidate_id": "c7", "at": 1.5},
     "answers": {"POST /api/jobs/job1/candidates/c7/frame": [{"path": "/data/jobs/job1/exports/c7-frame.png", "name": "c7-frame.png", "url": "/x"}]}},
    {"tool": "get_media_words", "args": {"media_id": "b" * 32, "job_id": "job1"},
     "answers": {f"GET /api/jobs/job1/media/{'b' * 32}/words": [media_words]}},
    {"tool": "get_media_words", "args": {"media_id": "b" * 32, "job_id": "job1", "again": True},
     "answers": {f"GET /api/jobs/job1/media/{'b' * 32}/words": [media_words],
                 f"POST /api/jobs/job1/media/{'b' * 32}/words": [media_words | {"status": "failed", "error": "No sound", "words": None}]}},
    {"tool": "list_presets", "args": {}, "answers": {"GET /api/presets": [presets]}},
    {"tool": "list_presets", "args": {"include_styles": True}, "answers": {"GET /api/presets": [presets]}},
    {"tool": "list_presets", "args": {"kind": "text"}, "answers": {"GET /api/text-presets": [text_presets]}},
    {"tool": "list_presets", "args": {"kind": "text", "include_styles": True}, "answers": {"GET /api/text-presets": [text_presets]}},
    {"tool": "list_presets", "args": {"kind": "export"}, "answers": {"GET /api/export-presets": [{"presets": [], "default": "x", "available": ["h264"]}]}},
    {"tool": "list_presets", "args": {"kind": "template"}, "answers": {"GET /api/templates": [[template]]}},
    {"tool": "apply_template", "args": {"job_id": "job1", "candidate_ids": ["c7"], "template_id": "t1", "dry_run": True},
     "answers": {"POST /api/jobs/job1/templates/apply": [{"candidates": [{"candidate_id": "c7", "revision": 4, "edits": {"text_layers": [{"id": "t9", "template": "t1"}], "word_edits": [{"at": 1.0, "media": None, "template": "gone"}]}, "notices": []}]}],
                 "GET /api/templates": [templates]}},
    {"tool": "list_assets", "args": {},
     "answers": {"GET /api/fonts": [[face]], "GET /api/logos": [[{"id": "lg", "name": "Logo"}]], "GET /api/media": [[{"id": "m", "name": "song"}]],
                 "GET /api/looks": [[look]], "GET /api/audio-effects": [[{"id": "echo"}]], "GET /api/video-effects": [[{"id": "glow"}]],
                 "GET /api/voices": [voices]}},
    {"tool": "list_assets", "args": {"kind": "voices", "language": "en"}, "answers": {"GET /api/voices": [voices]}},
    {"tool": "list_assets", "args": {"kind": "fonts"}, "answers": {"GET /api/fonts": [[face]]}},
    {"tool": "get_channel_profile", "args": {}, "answers": {"GET /api/profile": [{"niche": "bisnis", "audience": "", "clip_style": "", "avoid": ""}]}},
    {"tool": "list_candidate_revisions", "args": {"job_id": "job1", "candidate_id": "c7"},
     "answers": {"GET /api/jobs/job1/candidates/c7/revisions": [(500, None)]}},
]

current: dict[str, Any] = {}


fake_api = FastAPI()


@fake_api.api_route("/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
async def answer(path: str, request: Request) -> Response:
    body = await request.body()
    key = f"{request.method} /{path}"
    current["requests"].append({
        "method": request.method, "path": f"/{path}", "params": dict(request.query_params) or None,
        "json": json.loads(body) if body else None,
        "headers": {name: value for name, value in request.headers.items() if name.startswith("x-edit")},
    })
    queue = current["answers"].get(key)
    if not queue:
        return JSONResponse({"detail": f"No canned answer for {key}"}, status_code=599)
    given = queue.pop(0)
    status, value = given if isinstance(given, tuple) else (200, given)
    if value is None:
        return PlainTextResponse("boom", status_code=status)
    return JSONResponse(value, status_code=status)


default_text_style = next(preset for preset in builtin_text_presets() if preset.id == "text").style
mcp_server.workspace_for_app_context = lambda app: SimpleNamespace(
    text_presets=SimpleNamespace(default=lambda: SimpleNamespace(style=default_text_style)),
    media=SimpleNamespace(retimed=lambda media: SimpleNamespace(find=lambda size, retime: None)),
    store=SimpleNamespace(get=lambda job_id: SimpleNamespace(source=None), job_dir=lambda job_id: Path("/job")),
)
mcp_server.source_copies = lambda job_dir, source: SimpleNamespace(find=lambda size, retime: None)
unscoped = build_mcp(fake_api, authenticated=False)


async def call(case: dict) -> dict:
    current["requests"] = []
    current["answers"] = {key: list(values) for key, values in case["answers"].items()}
    try:
        result: CallToolResult = await unscoped.call_tool(case["tool"], case["args"])
        text = "\n".join(block.text for block in result.content if isinstance(block, TextContent))
        ok = not result.is_error
    except Exception as error:  # as the server answers a call that raised (_handle_call_tool)
        ok, text = False, str(error)
    return {**case, "answers": case["answers"], "requests": current["requests"], "ok": ok, "text": text}


calls = [asyncio.run(call(case)) for case in CALLS]
for each in calls:
    for key, values in each["answers"].items():
        each["answers"][key] = [list(value) if isinstance(value, tuple) else [200, value] for value in values]


# ---- One scripted turn through each adapter ----

def data(*chunks: dict) -> str:
    return "".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks)


HOOK = {"job_id": "job1", "candidate_id": "c7", "changes": {"hook_text": "Agent hook"}}


def chat_chunk(delta: dict, finish: str | None = None) -> dict:
    return {"id": "c", "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}


CHAT_REPLIES = [
    data(
        chat_chunk({"role": "assistant", "reasoning_content": "Plan."}),
        chat_chunk({"tool_calls": [{"index": 0, "id": "call-0", "type": "function", "function": {"name": "edit_candidate", "arguments": json.dumps(HOOK)[:12]}}]}),
        chat_chunk({"tool_calls": [{"index": 0, "function": {"arguments": json.dumps(HOOK)[12:]}}]}),
        chat_chunk({"tool_calls": [{"index": 1, "id": "call-1", "type": "function", "function": {"name": "get_candidate", "arguments": "{oops"}}]}),
        chat_chunk({}, "tool_calls"),
    ) + "data: [DONE]\n\n",
    data(chat_chunk({"content": "Do"}), chat_chunk({"content": "ne."}), chat_chunk({}, "stop")) + "data: [DONE]\n\n",
]


def sse_events(*named: dict) -> str:
    return "".join(f"event: {event['type']}\ndata: {json.dumps(event)}\n\n" for event in named)


def message(*blocks: list[dict], stop: str) -> str:
    start = {"type": "message_start", "message": {"id": "msg", "type": "message", "role": "assistant", "model": "claude-sonnet-5-5", "content": [],
                                                  "stop_reason": None, "stop_sequence": None, "usage": {"input_tokens": 10, "output_tokens": 1}}}
    end = [{"type": "message_delta", "delta": {"stop_reason": stop, "stop_sequence": None}, "usage": {"output_tokens": 5}}, {"type": "message_stop"}]
    return sse_events(start, *(event for block in blocks for event in block), *end)


def block(index: int, start: dict, *deltas: dict) -> list[dict]:
    return [{"type": "content_block_start", "index": index, "content_block": start},
            *({"type": "content_block_delta", "index": index, "delta": delta} for delta in deltas),
            {"type": "content_block_stop", "index": index}]


ANTHROPIC_REPLIES = [
    message(
        block(0, {"type": "thinking", "thinking": "", "signature": ""},
              {"type": "thinking_delta", "thinking": "Plan."}, {"type": "signature_delta", "signature": "sig-1"}),
        block(1, {"type": "text", "text": ""}, {"type": "text_delta", "text": "On it."}),
        block(2, {"type": "tool_use", "id": "call-0", "name": "edit_candidate", "input": {}},
              {"type": "input_json_delta", "partial_json": json.dumps(HOOK)[:10]},
              {"type": "input_json_delta", "partial_json": json.dumps(HOOK)[10:]}),
        stop="tool_use",
    ),
    message(block(0, {"type": "text", "text": ""}, {"type": "text_delta", "text": "Done."}), stop="end_turn"),
]


def gemini_chunk(*parts: dict, finish: str | None = None) -> dict:
    candidate = {"content": {"role": "model", "parts": list(parts)}, "index": 0}
    return {"candidates": [candidate | ({"finishReason": finish} if finish else {})]}


GEMINI_REPLIES = [
    data(
        gemini_chunk({"text": "Plan.", "thought": True}),
        gemini_chunk({"text": "On it."}),
        gemini_chunk({"functionCall": {"id": "call-0", "name": "edit_candidate", "args": HOOK}, "thoughtSignature": "c2lnLTE="},
                     {"functionCall": {"name": "get_candidate", "args": {"job_id": "job1", "candidate_id": "c7"}}}, finish="STOP"),
    ),
    data(gemini_chunk({"text": "Done."}, finish="STOP")),
]

SCRIPTS = {"deepseek": CHAT_REPLIES, "openai-compatible": CHAT_REPLIES, "anthropic": ANTHROPIC_REPLIES, "gemini": GEMINI_REPLIES}
KEPT_HEADERS = ("authorization", "x-api-key", "x-goog-api-key", "anthropic-version", "content-type", "accept")


class Endpoint:
    def __init__(self) -> None:
        self.calls: list = []

    async def list_tools(self) -> ListToolsResult:
        return ListToolsResult(tools=tools)

    async def call_tool(self, name: str, args: dict) -> CallToolResult:
        self.calls.append([name, args])
        if name == "get_candidate":
            return CallToolResult(content=[TextContent(type="text", text="Error executing tool get_candidate: No Job job1")], is_error=True)
        return CallToolResult(content=[TextContent(type="text", text="x" * 13_000)], is_error=False)

    def connect(self):
        endpoint = self

        class Connected:
            async def __aenter__(self):
                return endpoint

            async def __aexit__(self, *exc):
                return False

        return Connected()


def run_turn(provider_id: str, images: list[ImageInput]) -> dict:
    replies = list(SCRIPTS[provider_id])
    requests: list[dict] = []

    def record(method: str, url: str, headers, body: bytes) -> str:
        sent = json.loads(body)
        # The tools, the same in every request, are kept once (`declared`).
        declared.setdefault(provider_id, sent.get("tools"))
        if sent.get("tools") == declared[provider_id]:
            sent["tools"] = "<tools>"
        requests.append({"method": method, "url": url, "headers": {k: v for k, v in headers.items() if k.lower() in KEPT_HEADERS},
                         "body": sent})
        return replies.pop(0)

    async def handle(request: httpx.Request) -> httpx.Response:
        text = record(request.method, str(request.url), request.headers, request.content)
        return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=text.encode())

    async def handle2(request: httpx2.Request) -> httpx2.Response:
        text = record(request.method, str(request.url), request.headers, request.content)
        return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=text.encode())

    provider = provider_by_id(provider_id)
    transport = httpx2.MockTransport(handle2) if provider_id == "anthropic" else httpx.MockTransport(handle)
    base_url = "https://llm.example.com/v1/" if provider_id == "openai-compatible" else None
    endpoint = Endpoint()
    context = TurnContext(
        turn="t1", provider=provider, model=provider.default_model or "gpt-5",
        credential=Credential(api_key="sk-test", base_url=base_url, source="saved"),
        system="You edit one Candidate.",
        history=[ChatMessage(role="user", text="Hi"), ChatMessage(role="assistant", text="Hello.")],
        prompt="Set the hook", tools=endpoint, http_transport=transport, images=images,
    )

    async def collect() -> list[dict]:
        return [event.model_dump(mode="json") async for event in driver_for(provider)(context)]

    events = asyncio.run(collect())
    return {"provider": provider_id, "model": context.model, "base_url": base_url, "replies": SCRIPTS[provider_id], "images": [i.model_dump() for i in images],
            "requests": requests, "events": events, "calls": endpoint.calls}


declared: dict = {}
IMAGES = [ImageInput(media_type="image/png", data="iVBORw0KGgo="), ImageInput(media_type="image/jpeg", data="/9j/4AAQ")]
turns = [run_turn(provider, []) for provider in SCRIPTS] + [run_turn(provider, IMAGES) for provider in ("deepseek", "anthropic", "gemini")]

# ---- Pure helpers ----

summaries = [
    {"name": name, "arguments": args, "summary": tool_summary(name, arguments(ToolCall(name=name, arguments=args)))}
    for name, args in [
        ("edit_candidate", json.dumps({"job_id": "j", "candidate_id": "c", "changes": {"hook_text": "x", "start": 1}})),
        ("edit_candidate", json.dumps({"changes": {}})),
        ("merge_candidate_items", json.dumps({"job_id": "j", "text_layers": [{}, {}], "music": [{}], "grade": {}})),
        ("merge_candidate_items", json.dumps({"job_id": "j"})),
        ("get_transcript", json.dumps({"job_id": "j", "start": 4.5, "words": True, "end": None})),
        ("show_ui", json.dumps({"spec": {"kind": "callout", "tone": "info", "body": "A long body " * 10}})),
        ("list_assets", ""),
        ("list_assets", "[1]"),
        ("get_candidate", "{bad"),
        ("x", json.dumps({"text": "héllo wörld ünïcode " * 3, "n": 1.5, "list": [1, 2], "s": "é" * 39, "t": "é" * 40})),
    ]
]
texts = ["short", "a" * 12_000, "a" * 12_001, "é" * 7000, "x" * 4096, "x" * 4097]
trims = [{"text_length": len(t), "head": t[:2], "trimmed_length": len(trimmed(t)), "tail": trimmed(t)[-200:]} for t in texts]
shows = [{"text": t[:5], "length": len(t), "tool": tool, "shown_length": len(shown(t, tool)), "tail": shown(t, tool)[-3:]} for t in texts for tool in ("get_candidate", "show_ui", "mcp__ai-clipper__show_ui")]

specs = [
    {"kind": "choices", "title": "Pick", "options": [{"label": "A", "prompt": "Do A", "detail": None}, {"label": "B", "prompt": "Do B", "detail": "more"}]},
    {"kind": "choices", "options": [{"label": "A", "prompt": "a"}]},
    {"kind": "choices", "options": [{"label": "L" * 81, "prompt": "a"}, {"label": "B", "prompt": "b"}]},
    {"kind": "candidate"},
    {"kind": "candidate", "note": "After", "frame": "/x.png"},
    {"kind": "candidate", "extra": 1},
    {"kind": "table", "columns": ["a", "b"], "rows": [["1", 2], [3.5, "x"]]},
    {"kind": "table", "columns": ["a", "b"], "rows": [["1"]]},
    {"kind": "table", "columns": [], "rows": []},
    {"kind": "key_values", "title": None, "items": [{"label": "Length", "value": 12.5}, {"label": "Name", "value": "x"}]},
    {"kind": "key_values", "items": []},
    {"kind": "callout", "tone": "warning", "body": "Careful", "checklist": [{"text": "one", "done": True}]},
    {"kind": "callout", "tone": "loud", "body": "x"},
    {"kind": "callout", "tone": "info"},
    {"kind": "nope"},
    {"options": []},
    {"kind": "table", "columns": ["a"], "rows": [[True]]},
]
ui = []
for spec in specs:
    try:
        output = UI_SPEC.validate_python(spec).model_dump_json(exclude_none=True)
    except Exception:
        output = None
    ui.append({"spec": spec, "output": output, "parsed": parsed(output) if output else parsed(json.dumps(spec))})

event_script = [
    {"type": "thought", "turn": "t", "delta": "Hmm"},
    {"type": "thought", "turn": "t", "delta": " ok"},
    {"type": "text", "turn": "t", "delta": "Let me"},
    {"type": "text", "turn": "t", "delta": " see."},
    {"type": "tool_started", "turn": "t", "call": "c1", "tool": "show_ui", "summary": "spec=…", "input": "{}"},
    {"type": "tool_started", "turn": "t", "call": "c2", "tool": "edit_candidate", "summary": "sets hook_text", "input": None},
    {"type": "tool_finished", "turn": "t", "call": "c1", "ok": True, "output": json.dumps({"kind": "candidate", "note": "n"}), "input": "{\"a\":1}"},
    {"type": "tool_finished", "turn": "t", "call": "c2", "ok": False, "error": "nope", "revision": 5, "input": "{\"b\":2}"},
    {"type": "text", "turn": "t", "delta": "Done."},
    {"type": "turn_finished", "turn": "t", "stop": "end_turn"},
]
parts: list = []
folded = []
for event in event_script:
    parts = with_event(parts, EVENT.validate_python(event))
    folded.append([part.model_dump(mode="json") for part in parts])
turn_record = TranscriptTurn(id="t", provider="gemini", model="m", prompt="p", parts=parts, stop="end_turn", started_at="2026-12-01T00:00:00Z")

schemas = [server["tools"][i]["inputSchema"] for i in range(len(server["tools"]))]
gemini_schemas = [gemini_schema(schema) for schema in schemas] + [gemini_schema({
    "type": "object", "$defs": {"Node": {"type": "object", "properties": {"child": {"$ref": "#/$defs/Node"}, "title": {"type": "string"}}, "additionalProperties": False}},
    "properties": {"root": {"$ref": "#/$defs/Node", "description": "beside"}, "missing": {"$ref": "#/$defs/Gone"}, "properties": {"type": "object"}},
})]

# ---- Plan views: the dry run's answer of each fixture preview ----

plan_views = [
    {"name": case["name"], "view": _plan_view(case["preview"], lambda segment: False, lambda name: f"/api/jobs/job1/texts/{name}")}
    for case in PREVIEW["cases"]
]

# ---- The providers, as listed ----

statuses = []
for provider in PROVIDERS:
    if provider.kind == "api":
        statuses.append({"provider": provider.model_dump(mode="json"), "none": api_status(provider, None).model_dump(mode="json"),
                         "saved": api_status(provider, Credential(api_key="k", model="m1", source="saved")).model_dump(mode="json"),
                         "env": api_status(provider, Credential(api_key="k", base_url="https://b.example", source="env")).model_dump(mode="json")})
    else:
        statuses.append({"provider": provider.model_dump(mode="json")})

prompt_candidate = CANDIDATE.validate_python(candidate)
prompt = {"job_id": "job1", "candidate": candidate, "text": system_prompt(server["instructions"], "job1", prompt_candidate)}

OUT.write_text(json.dumps({
    "server": server, "prompt": prompt, "calls": calls, "turns": turns, "summaries": summaries, "trims": trims, "shows": shows,
    "declared": declared, "ui": ui, "events": event_script, "folded": folded, "turn_text": turn_text(turn_record), "schemas": gemini_schemas,
    "plan_views": plan_views, "providers": statuses, "default_text_style": TypeAdapter(type(default_text_style)).dump_python(default_text_style, mode="json"),
}, ensure_ascii=False))
print(len(calls), "calls,", len(turns), "turns")
