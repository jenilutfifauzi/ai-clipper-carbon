"""Writes review.json beside it: the backend's snapping of review edits to Words (selection.snap,
review.update and add_manual with a Transcript, keyframes.rewindow), for test/local-jobs.test.mjs to
check the phone's port against.

Run from backend/: uv run python ../mobile/test/fixtures/make_review_fixture.py
"""

import json
from dataclasses import replace
from pathlib import Path

from pydantic import TypeAdapter

from app.api import CandidateUpdate
from app.candidates import Candidate, Ease, Keyframe, Origin, manual_candidate
from app.config import SelectionTuning
from app.keyframes import rewindow
from app.review import Episode, InvalidEdit, add_manual, update
from app.selection import snap
from app.transcript import Segment, Transcript, Word

OUT = Path(__file__).with_name("review.json")
CANDIDATES = TypeAdapter(list[Candidate])
KEYS = TypeAdapter(list[Keyframe])

texts = "Jadi gue pernah rugi lima ratus juta. Serius? Iya beneran, waktu itu umur dua puluh. Terus gue bangkit lagi pelan pelan.".split()
words, t = [], 1.0
for i, text in enumerate(texts):
    words.append(Word(text, round(t, 3), round(t + 0.4, 3)))
    t += 0.5 + (0.9 if text.endswith((".", "?")) else 0)
transcript = Transcript("id", "whisper", words, [Segment(" ".join(texts), words[0].start, words[-1].end)])
duration = 20.0
tuning = SelectionTuning()
episode = Episode(transcript, duration, 90, tuning, source=(1920, 1080))

snaps = [[start, end, snap(transcript, duration, tuning, start, end)] for start, end in [(0, 20), (2.2, 6.1), (3.45, 3.5), (12.6, 12.65), (5.0, 5.4), (0.5, 1.2)]]

ease = Ease(0.42, 0.0, 0.58, 1.0)
keyed = [Keyframe(0.0, 1.0), Keyframe(1.0, 2.0, ease), Keyframe(3.0, 0.5, ease), Keyframe(4.0, 1.5)]
rewindows = [
    [json.loads(KEYS.dump_json(keyed)), start, end, json.loads(KEYS.dump_json(rewindow(keyed, start, end)))]
    for start, end in [(0, 4), (0.5, 3.5), (-0.3, 2.0), (1.0, 3.0), (0.98, 3.02), (2.0, 10.0)]
]

ai = replace(manual_candidate("c1", words[2].start - 0.35, words[8].end + 0.45), origin=Origin.AI, predicted_score=80)
# The episode's Segments key their volume only: their Layouts frame them.
keys = {"volume": [{"at": 0, "value": 1}, {"at": 0.9, "value": 1.4, "ease": list(ease)}, {"at": 1.6, "value": 0.2}, {"at": 2.1, "value": 0.5}]}
cases = [
    ("trim", {"start": 2.2, "end": 6.1}),
    ("no words", {"start": 3.45, "end": 3.5}),
    ("cut", {"segments": [
        {"id": "s1", "start": 1.1, "end": 4.3, "speed": 1.5, "keys": keys},
        {"id": "s2", "start": 6.05, "end": 9.9, "reverse": True, "keys": keys},
        {"id": "s3", "start": 12.2, "end": 12.2, "hold": 1.0},
        {"id": "s4", "start": 10.2, "end": 12.2},
    ]}),
    ("as filmed", {"segments": [{"id": "s1", "start": 2.2, "end": 6.1}]}),
]
updates = []
for name, body in cases:
    try:
        _, after = update([ai], "c1", CandidateUpdate.model_validate(body).change, episode)
        updates.append({"name": name, "body": body, "candidate": json.loads(CANDIDATES.dump_json([after]))[0]})
    except InvalidEdit as exc:
        updates.append({"name": name, "body": body, "error": str(exc)})
_, added = add_manual([ai], 7.3, 11.0, episode)

fixture = {
    "transcript": {"words": [[w.text, w.start, w.end] for w in words]},
    "duration": duration,
    "snaps": snaps,
    "rewindows": rewindows,
    "candidate": json.loads(CANDIDATES.dump_json([ai]))[0],
    "updates": updates,
    "added": [added.start, added.end],
}
OUT.write_text(json.dumps(fixture, indent=1, ensure_ascii=False) + "\n")
print(f"{OUT}: {len(snaps)} snaps, {len(rewindows)} rewindows, {len(updates)} updates")
