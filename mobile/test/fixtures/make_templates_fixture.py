"""Writes templates.json beside it: Templates captured from Candidates and applied to others by the
backend's own app/templates.py (capture, apply, anchored), for test/local-templates.test.mjs to check
the phone's port (src/local/render/templatesApply.ts) against.

Run from backend/: uv run python ../mobile/test/fixtures/make_templates_fixture.py
"""

import json
from dataclasses import asdict, replace
from datetime import UTC, datetime
from pathlib import Path

from pydantic import TypeAdapter

from app import templates
from app.candidates import Candidate, manual_candidate
from app.review import CandidateChange

OUT = Path(__file__).with_name("templates.json")
CANDIDATE = TypeAdapter(Candidate)
CAPTURED = TypeAdapter(templates.Captured)
TEMPLATE = TypeAdapter(templates.Template)
CHANGE = TypeAdapter(CandidateChange)
VIDEO, SONG, OTHER = "a" * 32, "b" * 32, "c" * 32


def candidate(fields: dict) -> Candidate:
    base = CANDIDATE.dump_python(manual_candidate(fields.pop("id"), fields.pop("start"), fields.pop("end")), mode="json")
    return CANDIDATE.validate_python({**base, **fields})


ease = [0.42, 0.0, 0.58, 1.0]
source = candidate({
    "id": "c1", "start": 10.0, "end": 40.0, "title": "Rugi lima ratus juta", "hook_text": "Gue *pernah* rugi", "hook_kicker": "KISAH",
    "hook_start": 2.5, "hook_secs": 4.0, "layout": "blur",
    "segments": [
        {"id": "intro", "start": 0.0, "end": 3.0, "media": VIDEO},
        {"id": "s1", "start": 10.0, "end": 20.0, "grade": {"adjust": {"exposure": 0.4}, "look": None, "intensity": 100}, "audio_effects": [{"id": "normalize", "params": {"target": -16}, "enabled": True}]},
        {"id": "mid", "start": 1.0, "end": 2.0, "media": VIDEO},
        {"id": "s2", "start": 25.0, "end": 40.0, "speed": 1.5},
        {"id": "outro", "start": 0.5, "end": 4.5, "media": VIDEO},
    ],
    "transitions": [{"after": "intro", "kind": "fade", "secs": 0.5}, {"after": "s2", "kind": "slideleft", "secs": 0.4}],
    "text_layers": [
        {"id": "t1", "text": "{title} — {kicker}", "start": 0.2, "secs": 2.0},
        {"id": "t2", "text": "Ikuti {hook}", "start": 5.0, "secs": 20.0, "keys": {"opacity": [{"at": 0, "value": 0}, {"at": 1, "value": 1, "ease": ease}, {"at": 18, "value": 1}, {"at": 19.5, "value": 0}]}},
        {"id": "t3", "text": "Akhir", "start": 26.0, "secs": 3.0},
    ],
    "shapes": [{"id": "sh1", "start": 3.0, "secs": 23.9}],
    "music": [
        {"id": "m1", "media": SONG, "start": 0.0, "secs": 30.0, "offset": 5.0, "volume": 0.3, "keys": {"volume": [{"at": 0, "value": 0.2}, {"at": 29, "value": 0.6}]}},
        {"id": "m2", "start": 4.0, "secs": 3.0, "offset": 12.0},
    ],
    "overlays": [{"id": "o1", "media": OTHER, "start": 6.0, "secs": 5.0, "offset": 1.0}],
    "adjustment_layers": [{"id": "a1", "start": 1.0, "secs": 25.0, "fade_in": 0.5, "fade_out": 0.5}],
    "word_edits": [{"at": 1.234, "text": "Halo", "media": VIDEO}, {"at": 12.0, "text": "gue"}],
    "cue_edits": [{"at": 2.1, "media": VIDEO, "lines": [["Satu", "dua"]]}],
})
plain = candidate({"id": "c2", "start": 50.0, "end": 62.0, "title": "", "hook_text": "Kedua", "text_layers": [{"id": "t1", "text": "Punya sendiri", "start": 1.0, "secs": 4.0}]})
short = candidate({"id": "c3", "start": 70.0, "end": 73.5, "title": "Pendek", "hook_text": "Cepat", "segments": [{"id": "x1", "start": 70.0, "end": 73.5}]})

cases = []
for name, cand, overrides in [
    ("full", source, []),
    ("overrides", source, [templates.AnchorOverride(templates.LayerKind.TEXT_LAYERS, "t2", templates.AnchorKind.START), templates.AnchorOverride(templates.LayerKind.SHAPES, "sh1", templates.AnchorKind.END)]),
    ("plain", plain, []),
]:
    captured = templates.capture(cand, overrides)
    cases.append({"name": name, "candidate": CANDIDATE.dump_python(cand, mode="json"), "overrides": [asdict(o) for o in overrides], "captured": CAPTURED.dump_python(captured, mode="json")})

now = datetime(2026, 12, 1, tzinfo=UTC)
template = templates.Template("tmpl1", "Podcast", now, now, **templates.capture(source).contents())
template_json = TEMPLATE.dump_python(template, mode="json")
lengths = {VIDEO: 10.0, SONG: 12.0, OTHER: 3.0}


def change_json(change: CandidateChange) -> dict:
    dumped = CHANGE.dump_python(change, mode="json")
    return {key: value for key, value in dumped.items() if value is not None}


applies = []
for name, cand, tmpl, named in [
    ("onto plain", plain, template, {"tmpl1": template}),
    ("onto short", short, template, {"tmpl1": template}),
    ("onto itself", source, template, {"tmpl1": template}),
]:
    applied = templates.apply(tmpl, cand, named, lengths)
    applies.append({"name": name, "candidate": CANDIDATE.dump_python(cand, mode="json"), "template": "tmpl1", "named": True, "change": change_json(applied.change), "notices": applied.notices})

# Applied, then changed by hand, then taken off ("No Template"), and with its Template deleted.
once = templates.apply(template, plain, {"tmpl1": template}, lengths).change
names = {f.name for f in __import__("dataclasses").fields(Candidate)}
fields = {key: value for key, value in vars(once).items() if value is not None and key in names}
applied_plain = replace(plain, **fields)
hand = replace(applied_plain, text_layers=[replace(layer, text=layer.text + "!") if layer.template else layer for layer in applied_plain.text_layers])
for name, cand, tmpl, named in [("off", applied_plain, None, {"tmpl1": template}), ("off changed", hand, None, {"tmpl1": template}), ("off gone", applied_plain, None, {}), ("again", hand, template, {"tmpl1": template})]:
    applied = templates.apply(tmpl, cand, named, lengths)
    applies.append({
        "name": name, "candidate": CANDIDATE.dump_python(cand, mode="json"), "template": None if tmpl is None else "tmpl1",
        "named": bool(named), "change": change_json(applied.change), "notices": applied.notices,
    })

OUT.write_text(json.dumps({"captures": cases, "template": template_json, "lengths": lengths, "applies": applies}, indent=1) + "\n")
print(f"wrote {OUT}")
