"""Writes sound.json beside it: an item's sound alone (app/item_sound.py's `_alone` and file name) and its
Effected copy's plan and name (app/effected.py's `_unvolumed`, `copy_key`), from a Candidate planned
by the backend's own rendering.candidate_plan, for test/local-sound.test.mjs to check the phone's
port (src/local/render/itemSound.ts, effected.ts) against.

Run from backend/: uv run python ../mobile/test/fixtures/make_sound_fixture.py
"""

import json
import tempfile
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace

from pydantic import TypeAdapter

from app import effected, item_sound
from app.candidates import Candidate, manual_candidate
from app.config import CameraTuning, RenderTuning
from app.media import MediaItem, MediaKind
from app.planner import RenderPlan
from app.rendering import candidate_plan
from app.styles import PresetStore

OUT = Path(__file__).with_name("sound.json")
CANDIDATE = TypeAdapter(Candidate)
PLAN = TypeAdapter(RenderPlan)
VIDEO, SONG, MUTE = "a" * 32, "b" * 32, "c" * 32
now = datetime(2026, 12, 1, tzinfo=UTC)
items = {
    VIDEO: MediaItem(VIDEO, MediaKind.VIDEO, "intro.mp4", 1, 10.0, 1080, 1920, True, now, fps=30.0),
    SONG: MediaItem(SONG, MediaKind.AUDIO, "lagu.m4a", 1, 60.0, None, None, True, now),
    MUTE: MediaItem(MUTE, MediaKind.VIDEO, "bisu.mp4", 1, 8.0, 720, 1280, False, now, fps=25.0),
}
media = SimpleNamespace(find=lambda media_id: items.get(media_id))
presets = PresetStore(Path(tempfile.mkdtemp()) / "presets.json")
metadata = SimpleNamespace(duration=120.0, width=1920, height=1080, fps=29.97, codec="h264")


def candidate(fields: dict) -> Candidate:
    base = CANDIDATE.dump_python(manual_candidate(fields.pop("id"), fields.pop("start"), fields.pop("end")), mode="json")
    return CANDIDATE.validate_python({**base, **fields})


norm = [{"id": "normalize", "params": {"target": -16}, "enabled": True}, {"id": "denoise", "params": {"strength": 0.5}, "enabled": True}]
cut = candidate({
    "id": "k1", "start": 10.0, "end": 30.0, "title": "Rugi: 500/juta?", "source_volume": 0.8,
    "segments": [
        {"id": "s0", "start": 0.0, "end": 3.0, "media": VIDEO, "volume": 0.5, "audio_effects": norm},
        {"id": "s1", "start": 10.0, "end": 20.0, "speed": 1.5, "fade_in": 0.3, "audio_effects": norm, "keys": {"volume": [{"at": 0, "value": 0.2}, {"at": 2, "value": 1}]}},
        {"id": "s2", "start": 22.0, "end": 22.0, "hold": 1.0},
        {"id": "s3", "start": 25.0, "end": 30.0, "reverse": True, "muted": True},
        {"id": "s4", "start": 1.0, "end": 4.0, "media": MUTE},
    ],
    "music": [
        {"id": "m1", "media": SONG, "start": 1.0, "secs": 8.0, "offset": 3.0, "volume": 0.4, "duck": -12, "audio_effects": norm, "reverse": True},
        {"id": "m2", "start": 2.0, "secs": 4.0, "offset": 15.0},
        {"id": "m3", "media": SONG, "start": 0.0, "secs": 2.0, "volume": 0.0},
    ],
    "overlays": [{"id": "o1", "media": VIDEO, "start": 3.0, "secs": 2.0, "volume": 0.7, "audio_effects": norm}, {"id": "o2", "media": MUTE, "start": 4.0, "secs": 1.0}],
})
whole = candidate({"id": "k2", "start": 5.0, "end": 15.0, "title": ""})

settings = SimpleNamespace(render=RenderTuning(), camera=CameraTuning())
cases = []
for cand in (cut, whole):
    plan = candidate_plan(cand, metadata, None, [None] * len(cand.main_track()), presets, CameraTuning(), None, media)
    for kind, item_id in [
        *((item_sound.SoundOf.SEGMENT, s.id) for s in cand.main_track()), (item_sound.SoundOf.SEGMENT, "nope"),
        *((item_sound.SoundOf.MUSIC, m.id) for m in cand.music), *((item_sound.SoundOf.OVERLAY, o.id) for o in cand.overlays),
    ]:
        case = {"candidate": cand.id, "kind": kind.value, "id": item_id}
        try:
            alone, what = item_sound._alone(plan, cand, kind, item_id, media)
            case["alone"] = PLAN.dump_python(alone, mode="json")
            case["what"] = what
            case["name"] = f"{item_sound._file_name(cand.title) or f'clip-{cand.id}'} - {item_sound._file_name(what)}.wav"
        except (item_sound.NoItem, item_sound.NoSound) as exc:
            case["error"] = [type(exc).__name__, str(exc)]
        try:
            unvolumed = effected._unvolumed(SimpleNamespace(source=SimpleNamespace(metadata=metadata, video="master.mp4")), cand, kind, item_id, presets, settings, None, media, plan)
            case["unvolumed"] = PLAN.dump_python(unvolumed, mode="json")
            case["key"] = effected.copy_key(SimpleNamespace(source=SimpleNamespace(video="master.mp4")), unvolumed, settings)
        except (item_sound.NoItem, effected.NoCopy) as exc:
            case["copy_error"] = [type(exc).__name__, str(exc)]
        cases.append(case)
    cases.append({"plan": PLAN.dump_python(plan, mode="json"), "candidate": cand.id})

OUT.write_text(json.dumps({"candidates": {c.id: CANDIDATE.dump_python(c, mode="json") for c in (cut, whole)}, "items": {k: {"name": v.name, "has_audio": v.has_audio, "duration": v.duration} for k, v in items.items()}, "cases": cases}, indent=1) + "\n")
print(f"wrote {OUT}")
