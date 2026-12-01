"""Writes narration.json beside it: what the backend's own app/narration.py, app/voices.py and app/kokoro.py
make of scripts, names, Speeds, Voices, service answers and the sentences' join, for
test/local-narration.test.mjs to check the phone's port (src/local/stores/narration.ts, voices.ts)
against. The join's commands are captured from NarrationRunner._join (ffmpeg not run), with a fixed
loudnorm measurement, and its output made with this machine's ffmpeg from fixed sentences, for the test
to make again from the phone's commands and compare byte for byte.

Run from backend/: uv run python ../mobile/test/fixtures/make_narration_fixture.py
"""

import base64
import json
import shutil
import struct
import subprocess
import tempfile
import wave
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace

import httpx
import numpy as np

from app import narration, voices
from app.config import DEFAULT_ELEVENLABS_MODEL, DEFAULT_TTS_GEMINI_MODEL
from app.kokoro import KOKORO_VOICE_LIST, KOKORO_VOICES
from app.narration import NarrationRequest, NarrationRunner, _safe, native_speed, sentences

OUT = Path(__file__).with_name("narration.json")
fixture: dict = {}

SCRIPTS = [
    "Hello there. How are you?",
    "Wait?! Yes... it works.\n\nNew line here",
    "Pi is 3.14 and example.com isn't a break. Right!",
    "  Leading spaces.   Trailing\tspaces.  ",
    "Line one\r\nLine two\rLine three Four Five\x1cSix\x85Seven\vEight\fNine",
    "Kalimat satu… Kalimat dua? Ya!",
    "No mark at all",
    "...\n!!!\n— —\n123",
    "Café déjà vu. Ünïcödé text! 日本語。テスト",
    "Non\xa0breaking.\xa0Space.　Ideographic. Em.",
    "Ends with newline.\n",
    "A. . B",
    "",
    "\n\n",
    "Emoji 🎉 here. 🎉",
]
fixture["sentences"] = [{"text": text, "sentences": sentences(text)} for text in SCRIPTS]

NAMES = ["kokoro", "af_heart", "gemini", "Zephyr", "voice id", "a/b", "", "ünï", "21m00Tcm4TlvDq8ikWAM", "x.y", "🎉"]
fixture["safe"] = [{"name": name, "safe": _safe(name)} for name in NAMES]

engines = {
    "none": SimpleNamespace(takes_speed=False, speed_range=(1.0, 1.0)),
    "kokoro": SimpleNamespace(takes_speed=True, speed_range=(0.5, 2.0)),
    "openai": SimpleNamespace(takes_speed=True, speed_range=(0.25, 4.0)),
    "elevenlabs": SimpleNamespace(takes_speed=True, speed_range=(0.7, 1.2)),
}
fixture["native_speed"] = [
    {"engine": name, "range": list(engine.speed_range), "takes": engine.takes_speed, "speed": speed, "native": native_speed(engine, speed)}
    for name, engine in engines.items()
    for speed in (0.5, 0.65, 1.0, 1.25, 1.5, 2.0)
]

asdict = lambda voice: {"id": voice.id, "name": voice.name, "detail": voice.detail, "language": voice.language}  # noqa: E731
fixture["voices"] = {
    "gemini": [asdict(voice) for voice in voices.GEMINI_VOICES],
    "openai": [asdict(voice) for voice in voices.OPENAI_VOICES],
    "kokoro": [asdict(voice) for voice in KOKORO_VOICE_LIST],
    "kokoro_sids": KOKORO_VOICES,
}

LISTED = [
    {"voice_id": "a1", "name": "Rachel", "labels": {"gender": "female", "accent": "american"}, "category": "premade"},
    {"voice_id": "b2", "name": "", "labels": {"accent": " BRITISH "}, "category": "cloned"},
    {"voice_id": "c3", "labels": None, "category": None},
    {"voice_id": "d4", "name": "Solo", "labels": {"gender": "male"}},
    {"voice_id": "e5", "name": "X", "labels": {}, "category": "generated"},
]
fixture["elevenlabs_voices"] = [{"voice": voice, "made": asdict(voices._elevenlabs_voice(voice))} for voice in LISTED]


def answer(status: int, body, headers: dict | None = None) -> httpx.Response:
    content = body if isinstance(body, bytes) else json.dumps(body).encode() if not isinstance(body, str) else body.encode()
    return httpx.Response(status, content=content, headers=headers or {}, request=httpx.Request("POST", "https://example.com"))


ERRORS = [
    (400, {"error": {"message": "API key not valid. Please pass a valid API key."}}, {}),
    (400, {"error": {"message": "Bad voice"}}, {}),
    (401, {"error": {"message": "Unauthorized"}}, {}),
    (403, "forbidden text", {}),
    (429, {"error": {"message": "Slow down"}}, {"retry-after": "7"}),
    (429, {"error": {"message": "Slow down"}}, {"retry-after": "120"}),
    (503, "", {"retry-after": "Wed, 21 Oct 2015 07:28:00 GMT"}),
    (500, {"error": {}}, {"retry-after": "-1"}),
    (502, {"error": {"message": ""}}, {"retry-after": " 2.5 "}),
    (504, "x" * 300, {"retry-after": "1_0"}),
    (404, {"detail": {"status": "voice_not_found", "message": "No such voice"}}, {}),
    (401, {"detail": {"status": "quota_exceeded", "message": "Out of credits"}}, {}),
    (422, {"detail": [{"msg": "field required"}, {"msg": "text too long"}]}, {}),
    (400, {"detail": "plain detail"}, {}),
    (429, {"detail": {"status": "too_many_concurrent_requests"}}, {"retry-after": "inf"}),
    (418, b"\xff\xfe", {}),
]
openai_settings = SimpleNamespace(tts_base_url="https://api.openai.com/v1", tts_api_key="k", tts_model="gpt-4o-mini-tts", tts_voices=(), tts_style=None)


def described(error: voices.SpeechError) -> dict:
    return {"kind": type(error).__name__, "message": str(error), "retry_after": getattr(error, "retry_after", None)}


fixture["errors"] = [
    {
        "status": status,
        "body": body if isinstance(body, str) else base64.b64encode(body).decode() if isinstance(body, bytes) else json.dumps(body),
        "binary": isinstance(body, bytes),
        "headers": headers,
        "reason": answer(status, body).reason_phrase,
        "gemini": described(voices._gemini_error(answer(status, body, headers))),
        "openai": described(voices.OpenAiSpeech(openai_settings)._error(answer(status, body, headers))),
        "elevenlabs": described(voices._elevenlabs_error(answer(status, body, headers))),
    }
    for status, body, headers in ERRORS
]

# OpenAI-compatible engines as set up: label, Style, the body sent.
SETUPS = [
    {"tts_base_url": "https://api.openai.com/v1", "tts_model": "gpt-4o-mini-tts", "tts_style": None, "tts_voices": ()},
    {"tts_base_url": "https://api.openai.com/v1", "tts_model": "tts-1", "tts_style": None, "tts_voices": ()},
    {"tts_base_url": "http://User@LocalHost:8880/v1", "tts_model": "kokoro", "tts_style": True, "tts_voices": ("af_bella", "am_adam")},
    {"tts_base_url": "http://[::1]:9000", "tts_model": "GPT-4o-TTS", "tts_style": False, "tts_voices": ()},
]
fixture["openai"] = []
for setup in SETUPS:
    engine = voices.OpenAiSpeech(SimpleNamespace(tts_api_key="k", **setup))
    fixture["openai"].append({
        "settings": {**setup, "tts_voices": list(setup["tts_voices"])},
        "label": engine.label,
        "service": engine.service,
        "takes_style": engine.takes_style,
        "voices": [asdict(voice) for voice in engine.voices()],
        "bodies": [engine._body("Hi.", "alloy", style, speed) for style, speed in ((None, 1.0), ("  warm  ", 1.5), (" ", 0.7))],
    })

# Gemini's answers: the PCM read out of them, or the failure.
pcm = struct.pack("<5h", 1, -2, 300, -32768, 32767)
GEMINI = [
    {"candidates": [{"content": {"parts": [{"inlineData": {"mimeType": "audio/L16;codec=pcm;rate=24000", "data": base64.b64encode(pcm).decode()}}]}}]},
    {"candidates": [{"content": {"parts": [{"text": "hi"}, {"inlineData": {"mimeType": "audio/L16;rate=16000", "data": base64.b64encode(pcm[:3]).decode()}}, {"inlineData": {"data": base64.b64encode(pcm[3:]).decode()}}]}}]},
    {"candidates": [{"content": {"parts": [{"inlineData": {"mimeType": "audio/wav", "data": base64.b64encode(pcm).decode()}}]}}]},
    {"candidates": [{"finishReason": "SAFETY"}]},
    {"candidates": [{"content": {}}]},
    {},
]


def gemini_read(body: dict) -> dict:
    try:
        made = voices._gemini_audio(body)
    except voices.SpeechError as exc:
        return {"error": str(exc)}
    return {"samples": made.samples.tolist(), "rate": made.rate}


fixture["gemini_audio"] = [{"answer": body, "read": gemini_read(body)} for body in GEMINI]
fixture["gemini_body"] = [
    {"text": "Hi.", "voice": "Kore", "style": style, "body": None}
    for style in (None, "", "  ", " warm, unhurried ")
]
for case in fixture["gemini_body"]:
    sent = {}

    class Client:
        def post(self, url, json, headers, timeout):  # noqa: A002
            sent.update(url=url, json=json)
            return answer(200, GEMINI[0])

    settings = SimpleNamespace(gemini_api_key="k", tts_gemini_model="gemini-3.8-flash-lite-tts")
    voices.GeminiSpeech(settings, Client()).read(case["text"], case["voice"], case["style"])
    case["body"] = sent["json"]
    case["url"] = sent["url"]


# WAV answers, as voices._wav reads them.
def wav_bytes(channels: int, rate: int, frames: list[int], bits: int = 16, extra: bytes = b"", size: int | None = None) -> bytes:
    data = struct.pack(f"<{len(frames)}h", *frames) if bits == 16 else bytes(len(frames))
    fmt = struct.pack("<HHIIHH", 1, channels, rate, rate * channels * bits // 8, channels * bits // 8, bits)
    body = b"WAVE" + b"fmt " + struct.pack("<I", len(fmt)) + fmt + extra + b"data" + struct.pack("<I", len(data) if size is None else size) + data
    return b"RIFF" + struct.pack("<I", len(body)) + body


WAVS = [
    wav_bytes(1, 24000, [1, 2, 3, -4]),
    wav_bytes(2, 22050, [1, 2, 3, 4, -5, -6, 7, 8, 1, 0]),
    wav_bytes(2, 22050, [1, 2, 3]),
    wav_bytes(3, 8000, [3, 4, 5, -1, -2, -3]),
    wav_bytes(1, 16000, [5, 6, 7], size=0xFFFFFFFF),
    wav_bytes(1, 16000, [5, 6, 7], extra=b"LIST" + struct.pack("<I", 3) + b"abc\x00"),
    wav_bytes(1, 16000, [0, 0], bits=8),
    b"RIFF" + struct.pack("<I", 4) + b"WAVE",
    b"RIFF\x00\x00\x00\x00WAVEdata\x04\x00\x00\x00\x01\x00\x02\x00",
]


def wav_read(data: bytes) -> dict:
    try:
        made = voices._wav(data, "OpenAI TTS")
    except voices.SpeechError as exc:
        return {"error": str(exc)}
    return {"samples": made.samples.tolist(), "rate": made.rate}


fixture["wavs"] = [{"bytes": base64.b64encode(data).decode(), "read": wav_read(data)} for data in WAVS]

fixture["retry_after"] = [
    {"header": header, "secs": voices._retry_after(answer(429, "", {"retry-after": header}))}
    for header in ("7", "0", "30", "31", "2.5", " 3 ", "-1", "inf", "nan", "1e1", "1_0", "", "soon", "Wed, 21 Oct 2015 07:28:00 GMT", "+4", ".5", "5.")
]

fixture["primary_language"] = [{"language": lang, "primary": voices.primary_language(lang)} for lang in ("pt-BR", "EN", "en-GB", "id", "", None, "zh-Hans-CN")]


# default_engine over engines ready or not, local or cloud.
def engine_of(id_: str, local: bool, ready: bool):
    return SimpleNamespace(id=id_, local=local, ready=lambda: ready)


SETS = [
    [("gemini", False, True), ("kokoro", True, True)],
    [("gemini", False, False), ("kokoro", True, True)],
    [("gemini", False, True), ("kokoro", True, False)],
    [("openai", False, True), ("elevenlabs", False, True), ("kokoro", True, True)],
    [("kokoro", True, False)],
    [],
]
fixture["default_engine"] = [
    {"engines": [list(each) for each in group], "language": lang, "default": voices.default_engine([engine_of(*each) for each in group], lang)}
    for group in SETS
    for lang in ("en", "EN-us", "id", None, "fr")
]


# The runner's refusals, with fake engines.
class FakeEngine:
    def __init__(self, id_, label, ready=True, takes_style=False, voice_list=None):
        self.id, self.label, self._ready, self.takes_style = id_, label, ready, takes_style
        self.takes_speed, self.speed_range, self.local, self.service = False, (1.0, 1.0), False, label
        self._voices = voice_list or [voices.Voice("v1", "Voice one", "")]

    def ready(self):
        return self._ready

    def voices(self):
        return self._voices

    def load(self):
        pass


runner = NarrationRunner(
    SimpleNamespace(),
    [FakeEngine("plain", "Plain"), FakeEngine("styled", "Styled", takes_style=True), FakeEngine("off", "Off", ready=False)],
    Path("ffmpeg"),
    Path(tempfile.mkdtemp()),
)
runner._run = lambda *args: runner._busy.release()  # noqa: SLF001 - no thread: the slot is let go at once
REQUESTS = [
    {"text": "   ", "engine": "plain", "voice": "v1"},
    {"text": "x" * 5001, "engine": "plain", "voice": "v1"},
    {"text": "é" * 5000 + "  ", "engine": "plain", "voice": "v1"},
    {"text": "🎉" * 5001, "engine": "plain", "voice": "v1"},
    {"text": "Hi.", "engine": "nope", "voice": "v1"},
    {"text": "Hi.", "engine": "plain", "voice": "it's"},
    {"text": "Hi.", "engine": "off", "voice": "v1"},
    {"text": "Hi.", "engine": "plain", "voice": "v1", "speed": 2.5},
    {"text": "Hi.", "engine": "plain", "voice": "v1", "speed": 0.25},
    {"text": "Hi.", "engine": "plain", "voice": "v1", "style": "warm"},
    {"text": "Hi.", "engine": "plain", "voice": "v1", "style": "   "},
    {"text": "Hi.", "engine": "styled", "voice": "v1", "style": "warm"},
    {"text": "... !!!", "engine": "plain", "voice": "v1"},
    {"text": "Hello.", "engine": "plain", "voice": "v1"},
]
fixture["refusals"] = []
for asked in REQUESTS:
    try:
        runner.start(NarrationRequest(**asked))
        outcome = None
    except narration.NarrationRefused as exc:
        outcome = str(exc)
    fixture["refusals"].append({"request": asked, "refused": outcome})

# The join: its commands, captured, for sentences of these lengths, pauses and speeds.
measurement = {"input_i": "-23.45", "input_tp": "-5.10", "input_lra": "3.20", "input_thresh": "-33.80", "target_offset": "0.15"}
silent = {**measurement, "input_i": "-inf"}
JOINS = [
    {"lengths": [1.0], "pauses": 0.3, "speed": 1.0},
    {"lengths": [1.2345678, 0.5, 2.0], "pauses": 0.3, "speed": 1.0},
    {"lengths": [1.0, 1.0], "pauses": 0.0, "speed": 1.5},
    {"lengths": [0.75, 1.1], "pauses": 1.5, "speed": 0.5 / 0.7},
    {"lengths": [3.0, 0.1], "pauses": 0.8, "speed": 0.25},
    {"lengths": [1.0, 2.0], "pauses": 0.3, "speed": 1.0, "silent": True},
]
fixture["joins"] = []
for case in JOINS:
    commands = []

    def fake(command, case=case):
        commands.append(command)
        if len(commands) == 1:
            return "[Parsed_loudnorm_0 @ 0x1]\n" + json.dumps(silent if case.get("silent") else measurement, indent=1)
        return ""

    narration._ffmpeg, real = fake, narration._ffmpeg
    parts = [Path(f"/w/{i}.wav") for i in range(len(case["lengths"]))]
    runner._join(parts, case["lengths"], case["pauses"], case["speed"], Path("/w/out.wav"))  # noqa: SLF001
    narration._ffmpeg = real
    measured = silent if case.get("silent") else measurement
    fixture["joins"].append(
        {**case, "parts": [str(part) for part in parts], "out": "/w/out.wav", "measured": measured, "measure": commands[0][1:], "level": commands[1][1:]}
    )

# A real join with this machine's ffmpeg: two sentences of tones, for the test to make again.
work = Path(tempfile.mkdtemp())
rng = np.random.default_rng(7)
made_parts, made_lengths = [], []
for i, (secs, rate) in enumerate(((0.4, 24000), (0.6, 22050))):
    t = np.arange(int(secs * rate)) / rate
    samples = (0.3 * np.sin(2 * np.pi * (220 + 110 * i) * t) + 0.02 * rng.standard_normal(len(t))).clip(-1, 1)
    path = work / f"{i}.wav"
    with wave.open(str(path), "wb") as file:
        file.setnchannels(1)
        file.setsampwidth(2)
        file.setframerate(rate)
        file.writeframes((samples * 32767).round().astype("<i2").tobytes())
    made_parts.append(path)
    made_lengths.append(len(t) / rate)
ffmpeg = shutil.which("ffmpeg")
if ffmpeg:
    real_runner = NarrationRunner(SimpleNamespace(), [], Path(ffmpeg), work)
    out = real_runner._join(made_parts, made_lengths, 0.3, 1.25, work / "joined.wav")  # noqa: SLF001
    fixture["real_join"] = {
        "parts": [base64.b64encode(part.read_bytes()).decode() for part in made_parts],
        "lengths": made_lengths,
        "pauses": 0.3,
        "speed": 1.25,
        "joined": base64.b64encode(out.read_bytes()).decode(),
        "ffmpeg": subprocess.run([ffmpeg, "-version"], capture_output=True, text=True).stdout.splitlines()[0],
    }

fixture["stamp"] = {"date": [2026, 12, 1, 9, 5, 7], "name": f"Narration Heart {datetime(2026, 12, 1, 9, 5, 7).strftime('%Y-%m-%d %H.%M.%S')}.wav"}
fixture["samples"] = narration.SAMPLE_TEXTS
fixture["sample_sentences"] = {lang: sentences(text) for lang, text in narration.SAMPLE_TEXTS.items()}
fixture["settings_defaults"] = {"tts_gemini_model": DEFAULT_TTS_GEMINI_MODEL, "elevenlabs_model": DEFAULT_ELEVENLABS_MODEL}

OUT.write_text(json.dumps(fixture, ensure_ascii=False, indent=1) + "\n")
print(f"wrote {OUT}")
