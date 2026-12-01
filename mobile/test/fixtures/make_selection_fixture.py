"""Writes selection.json beside it: a made-up episode run through the backend's Selection with canned
LLM answers, for test/local-selection.test.mjs to check the phone's port against (the prompts byte for
byte, the Windows, the shortlist, the Candidates and the kept Score answers' keys).

Run from backend/: uv run python ../mobile/test/fixtures/make_selection_fixture.py
"""

import hashlib
import json
import random
from dataclasses import asdict
from pathlib import Path

from pydantic import TypeAdapter

from app.candidates import Candidate
from app.config import LlmChoice, SelectionTuning
from app.llm import ClipProposal, DetailResponse, LlmRequest, ScoreResponse, WindowScore
from app.profile import ChannelProfile
from app.prompts import PROMPT_VERSION
from app.selection import ScoredWindow, select
from app.transcript import Segment, Transcript, Word

OUT = Path(__file__).with_name("selection.json")
VOCABULARY = (
    "gue lo jadi nah terus itu yang ini bangkrut umur dua puluh juta orang baik kerja bisnis duit "
    "ternyata gimana kenapa beneran serius ketawa cerita mantap keluarga sekolah kantor modal rugi"
).split()

rng = random.Random(7)
words: list[Word] = []
segments: list[Segment] = []
# Each Segment's first and last Word.
lines: list[tuple[int, int]] = []
t = 1.2
while t < 3880:
    line: list[Word] = []
    for _ in range(rng.randint(4, 14)):
        text = rng.choice(VOCABULARY)
        roll = rng.random()
        if roll < 0.08:
            text += "."
        elif roll < 0.11:
            text += "?"
        elif roll < 0.12:
            text += ",”"
        elif roll < 0.13:
            text = text.capitalize() + "!"
        length = rng.uniform(0.18, 0.6)
        line.append(Word(text, round(t, 3), round(t + length, 3)))
        t += length + (rng.uniform(0.35, 1.2) if rng.random() < 0.05 else rng.uniform(0.0, 0.12))
    lines.append((len(words), len(words) + len(line) - 1))
    words += line
    segments.append(Segment(" ".join(w.text for w in line), line[0].start, line[-1].end))
    t += rng.uniform(0.1, 0.8) + (rng.uniform(20, 120) if rng.random() < 0.01 else 0)
    if 1300 < t < 3550:
        t = 3550.0  # a long silence, so that the file stays small and the episode passes the hour
transcript = Transcript("id", "whisper", words, segments)
duration = round(t + 3.5, 3)
profile = ChannelProfile(
    niche="Podcast bisnis   dan keuangan anak muda, cerita jatuh bangun pendiri usaha kecil di Indonesia; "
    "kami suka cerita yang jujur, lucu, dan punya angka nyata, bukan motivasi kosong.",
    audience="Pekerja kantoran 22–35 tahun\n\n  yang ingin mulai usaha sampingan",
    clip_style="",
    avoid="Politik, SARA",
)
brief = "Fokus  ke cerita *bangkrut* — dan bangkit lagi \U0001F525"


def window_scores(prompt: str) -> ScoreResponse:
    ids = [part.split('"')[0] for part in prompt.split('<window id="')[1:]]
    # One left out, one twice, the rest scored from the id.
    answers = [WindowScore(id=i, reason=f"momen {i}", score=(int(i[1:]) * 37) % 101) for i in ids[1:]]
    return ScoreResponse(windows=[*answers, WindowScore(id=ids[-1], reason="dup", score=0)])


def proposal(first: int, last: int, **fields) -> ClipProposal:
    def label(seconds: float) -> str:
        whole = int(seconds)
        return f"{whole // 3600}:{whole // 60 % 60:02}:{whole % 60:02}" if whole >= 3600 else f"{whole // 60}:{whole % 60:02}"

    base = dict(
        window_id="w002",
        topic=f"topik{first} {rng.choice(VOCABULARY)}",
        start=label(words[first].start),
        opening_words=" ".join(w.text for w in words[first : first + 7]),
        end=label(words[last + 1].start),
        closing_words=" ".join(w.text for w in words[last - 6 : last + 1]),
        reason=" a reason ",
        emotion=" funny ",
        hook_strength=70,
        retention_notes=" notes ",
        predicted_score=80,
        viral_hook_text="Gue pernah *rugi 500 juta* \U0001F525",
        hook_kicker="FAKTA",
        title=" Judul ",
        tiktok_description=" tt ",
        instagram_description=" ig ",
        shorts_description=" yt ",
        hashtags=["#bisnis", "bisnis", " # ", "anak muda", "##duit"],
    )
    return ClipProposal(**{**base, **fields})


def at(seconds: float) -> int:
    return next(i for i, w in enumerate(words) if w.start >= seconds)


proposals = [
    proposal(at(300), at(345), predicted_score=91),
    proposal(at(330), at(370), predicted_score=85, topic="overlaps the first"),
    proposal(at(352), at(395), predicted_score=84, topic="runs on from the first"),
    proposal(at(900), at(960), predicted_score=88, viral_hook_text="*semua kata*", hook_kicker="SEMANGAT"),
    proposal(at(1100), at(1130), predicted_score=88, hook_strength=90, opening_words="kata yang tidak ada di sana sama sekali", hook_kicker="rugi"),
    proposal(at(600), at(800), predicted_score=70, topic="too long"),
    proposal(at(1250), at(1262), predicted_score=60, topic="too short", start="20:50.5", end="1262"),
    proposal(at(3700), at(3750), predicted_score=75, topic="past the hour", viral_hook_text="x" * 30 + " " + "y" * 30 + " *z*"),
    proposal(at(3600), at(3640), predicted_score=65, topic="an unknown window", window_id="w999"),
    proposal(at(1000), at(1040), predicted_score=66, topic=f"topik{at(300)} again"),
]


def sha256(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


class FakeLlm:
    def __init__(self) -> None:
        self.score_requests: list[LlmRequest] = []
        self.detail_requests: list[LlmRequest] = []

    def score(self, request: LlmRequest) -> ScoreResponse:
        self.score_requests.append(request)
        return window_scores(request.prompt)

    def detail(self, request: LlmRequest) -> DetailResponse:
        self.detail_requests.append(request)
        return DetailResponse(clips=proposals)


llm = FakeLlm()
tuning = SelectionTuning()
selection = select(llm, tuning, transcript, duration, 20, 90, profile, brief)
choice = LlmChoice("gemini", "gemini-3.8-flash")
keys = [
    hashlib.sha256(json.dumps([PROMPT_VERSION, asdict(choice), r.temperature, r.prompt]).encode()).hexdigest()
    for r in llm.score_requests
]
fixture = {
    "transcript": {
        "language": transcript.language,
        # Words as [text, start, end], Segments as the indexes of their first and last Words.
        "words": [[w.text, w.start, w.end] for w in words],
        "segments": lines,
    },
    "duration": duration,
    "min_secs": 20,
    "max_secs": 90,
    "profile": asdict(profile),
    "brief": brief,
    "score_answers": [json.loads(window_scores(r.prompt).model_dump_json()) for r in llm.score_requests],
    "proposals": [json.loads(p.model_dump_json()) for p in proposals],
    # The prompts' SHA-256 (they hold the transcript, which would make the file large), and the first
    # Score prompt whole, to show what is compared.
    "score_prompts": [sha256(r.prompt) for r in llm.score_requests],
    "first_score_prompt": llm.score_requests[0].prompt,
    "score_keys": keys,
    "detail_prompt": sha256(llm.detail_requests[0].prompt),
    "target_count": selection.target_count,
    "windows": [json.loads(TypeAdapter(ScoredWindow).dump_json(w)) for w in selection.windows],
    "shortlist": selection.shortlist,
    "candidates": json.loads(TypeAdapter(list[Candidate]).dump_json(selection.candidates)),
}
OUT.write_text(json.dumps(fixture, ensure_ascii=False) + "\n")
print(f"{OUT}: {len(selection.windows)} Windows, {len(llm.score_requests)} Score prompts, {len(selection.candidates)} Candidates")
