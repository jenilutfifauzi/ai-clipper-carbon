"""Writes text.json beside it: the backend's text planning (planner.py's fit_hook, _hook, _captions,
match_edits, text_event, shape_event and font_metrics; styles.py's resolution; line_breaks.py; emoji.py)
for test/local-text.test.mjs to check the phone's port (src/local/render/plannerText.ts, styles.ts,
fonts.ts, lineBreaks.ts, emoji.ts) against.

Run from backend/: uv run python ../mobile/test/fixtures/make_text_fixture.py
(backend/assets/fonts holds the bundled Faces; there must be no assets/emoji, as on the phone.)
"""

import json
from dataclasses import asdict, replace
from pathlib import Path

from pydantic import TypeAdapter

from app import emoji
from app.candidates import CueEdit, Shape, TextLayer, WordEdit
from app.canvas import Box, canvas_for
from app.fonts import registry
from app.line_breaks import broken_lines
from app.planner import (
    Panel,
    SceneLayout,
    ScenePlan,
    _captions,
    _hook,
    fit_hook,
    font_metrics,
    match_edits,
    shape_event,
    text_event,
)
from app.styles import BUILTIN_PRESETS, CaptionStyle, HookStyle, InvalidStyle, PresetStore, StyleOverrides, StylePreset
from app.transcript import Word

OUT = Path(__file__).with_name("text.json")
assert not emoji._images(emoji.images_dir), "no emoji images: the phone has none"


def dump(adapter_type, value):
    return TypeAdapter(adapter_type).dump_python(value, mode="json")


fixture: dict = {"font_ids": registry().ids()}

# Faces' measures, read by fontTools.
metrics = {}
for face_id in ["montserrat-extrabold", "anton", "poppins-black", "poppins-bold", "bebas-neue", "kanit-black", "montserrat-regular"]:
    m = font_metrics(face_id)
    metrics[face_id] = {
        "advances": {str(ord(char)): advance for char, advance in m.advances.items()},
        "units": m.units, "em": m.em, "ascent": m.ascent, "cap_height": m.cap_height, "descent": m.descent,
    }
fixture["metrics"] = metrics

# Emoji clusters.
texts = ["Halo 🔥 dunia", "👍🏽 ok", "🇮🇩🇯🇵 flag", "#️⃣ 1⃣ key", "👨‍👩‍👧 family", "a‍b", "️ alone", "🏴󠁧󠁢󠁳󠁣󠁴󠁿 sco", "plain text", "❤️❤"]
fixture["clusters"] = [[text, emoji.clusters(text)] for text in texts]

# Line breaks, measured 10 px a code point.
breaks = [
    ("Ini adalah teks yang cukup panjang untuk dipecah", 150),
    ("Supercalifragilisticexpialidocious", 100),
    ("Harga -5 naik well-known (kata) halo !", 120),
    ("中文文本需要换行处理。好的", 50),
    ("Baris satu\n\nBaris tiga yang panjang sekali", 120),
    ("emoji 🔥🔥🔥 di sini 🇮🇩🇮🇩", 60),
    ("tab\tdan   spasi", 40),
    ("", 100),
]
fixture["line_breaks"] = [[text, width, broken_lines(text, width, lambda line: 10 * len(line))] for text, width in breaks]

# Styles: the built-in Presets and an owner's, resolved with overrides.
owner = StylePreset("abcd1234", "Mine", CaptionStyle(font="anton", size=90, tracking=2.5), HookStyle(shape="strips", size=70))
presets = [*BUILTIN_PRESETS, owner]
fixture["presets"] = dump(list[StylePreset], presets)
store = PresetStore.__new__(PresetStore)
store.all = lambda: presets  # type: ignore[method-assign]
style_cases = [
    ("default", {}),
    ("yellow-pop", {"caption": {"size": 120, "shadow": {"distance": 4}}, "hook": {"uppercase": True}}),
    ("abcd1234", {"watermark": {"kind": "text", "text": "@me", "opacity": 0.5}}),
    ("gone", {"caption": {"shadow": 3, "shadow_colour": "#ff0000"}}),
    ("minimal", {"hook": {"shadow": 0}}),
    ("default", {"caption": {"nope": 1}}),
    ("default", {"caption": {"size": 500}}),
    ("default", {"caption": {"colour": {"a": 1}}}),
    ("default", {"caption": {"shadow": {"far": 2}}}),
    ("default", {"hook": {"font": "no-such-font"}}),
]
resolved = []
for preset_id, overrides in style_cases:
    try:
        styles = store.styles(preset_id, TypeAdapter(StyleOverrides).validate_python(overrides))
        resolved.append([preset_id, overrides, {"caption": asdict(styles.caption), "hook": asdict(styles.hook), "watermark": asdict(styles.watermark)}])
    except InvalidStyle as exc:
        resolved.append([preset_id, overrides, {"error": str(exc)}])
fixture["styles"] = json.loads(json.dumps(resolved))

# The hook.
hook_styles = {
    "default": HookStyle(),
    "upper": HookStyle(uppercase=True, tracking=3.0, max_lines=3, font="anton"),
    "strips": HookStyle(shape="strips", align="left", size=92, max_lines=4, uppercase=True, radius=10, quote=True),
    "quote-top": HookStyle(font="montserrat-extrabold", size=76, max_lines=4, uppercase=True, border=8, quote=True, quote_place="top", position="middle", panel=True, box_opacity=1.0),
    "bare": HookStyle(shape="none", size=80, max_lines=4, uppercase=True, align="left", position="middle", quote=True),
    "bare-top": HookStyle(shape="none", quote=True, quote_place="top"),
    "custom": HookStyle(position="custom", y=1050, x=300, padding_x=20.0, padding_y=12.5, align="left", border=4),
    "bottom": HookStyle(position="bottom", font="poppins-black", size=84, max_lines=3, x=900),
    "tiny-lines": HookStyle(max_lines=1, line_height=1.3, size=160),
}
hook_texts = [
    ("Gue rugi *lima ratus juta* gara-gara ini", ""),
    ("Kenapa 🔥 semua orang salah paham soal investasi saham jangka panjang?", "FAKTA"),
    ("Satu", "Kicker yang sangat panjang sekali"),
    ("Straße groß *ß*", "info"),
    ("   ", ""),
    ("*unclosed emphasis here and some more words to wrap", "ok"),
]
hooks = []
for aspect in ["9:16", "16:9", "1:1"]:
    canvas = canvas_for(aspect)
    for name, style in hook_styles.items():
        for text, kicker in hook_texts:
            fitted = fit_hook(text, style, canvas=canvas)
            event = _hook(text, 30.0, style, canvas, 0.5, 3.0, kicker)
            hooks.append({
                "aspect": aspect, "style": name, "text": text, "kicker": kicker,
                "fit": [fitted[0], fitted[1]],
                "event": None if event is None else dump(type(event), event),
            })
fixture["hook_styles"] = {name: asdict(style) for name, style in hook_styles.items()}
fixture["hooks"] = json.loads(json.dumps(hooks))

# Captions.
spoken = "Jadi gue pernah rugi lima ratus juta. Serius? Iya beneran, waktu itu umur dua puluh. Terus gue bangkit lagi pelan pelan, 50% dari modal #1!".split()
words, t = [], 0.2
for i, text in enumerate(spoken):
    words.append(Word(text, round(t, 3), round(t + 0.35, 3)))
    t += 0.45 + (0.8 if text.endswith((".", "?", "!")) else 0) + (0.05 if i % 3 == 0 else 0)
duration = round(t + 0.5, 3)
portrait = canvas_for("9:16")


def scene(start, end, layout, panels):
    return ScenePlan(start, end, layout, [Panel(area, 100, 100, []) for area in panels])


scenes = [
    scene(0.0, 4.0, SceneLayout.TRACK, [Box(0, 0, 1080, 1920)]),
    scene(4.0, 9.0, SceneLayout.SPLIT, [Box(0, 0, 1080, 960), Box(0, 960, 1080, 960)]),
    scene(9.0, duration, SceneLayout.BLUR, [Box(0, 0, 1080, 1920), Box(0, 656, 1080, 608)]),
]
caption_styles = {
    "default": CaptionStyle(),
    "sentence": CaptionStyle(max_lines=2, max_chars=24, max_secs=5, pause_secs=0.7, uppercase=False),
    "tracked": CaptionStyle(tracking=4.0, max_words=3, font="anton", size=130),
    "custom": CaptionStyle(position="custom", y=1700, x=200, outline=10),
    "top": CaptionStyle(position="top", max_chars=8, size=200),
    "middle": CaptionStyle(position="middle", max_lines=3, max_chars=10),
}
word_edits = [
    WordEdit(at=words[3].start + 0.1, text="RUGI!!"),
    WordEdit(at=words[7].start + 0.05, break_before=True),
    WordEdit(at=words[12].end + 0.1, text=""),
    WordEdit(at=words[20].start, text="bangkit lagi"),
    WordEdit(at=words[5].start, text="x", media="aaaa"),
]
cue_edits = [
    (0, CueEdit(at=words[9].start + 0.1, shift=0.3, end_delta=0.5)),
    (2, CueEdit(at=words[14].start, x=700, y=900, scale=1.5)),
    (1, CueEdit(at=words[16].start, join=True)),
    (3, CueEdit(at=words[22].start, start_delta=-2.0)),
    (4, CueEdit(at=500.0, shift=1.0)),
]
caption_cases = []
for name, style in caption_styles.items():
    for variant in ["plain", "edited", "cut"]:
        kwargs: dict = {}
        edits: list = []
        if variant != "plain":
            edits = word_edits
            kwargs["cue_edits"] = cue_edits
        if variant == "cut":
            kwargs["cuts"] = [6.0, 12.5]
            kwargs["speeds"] = [1.0, 1.5, 0.5]
        cues, used = _captions(words, scenes, duration, style, edits, canvas=portrait, **kwargs)
        caption_cases.append({"style": name, "variant": variant, "cues": dump(list[type(cues[0])], cues) if cues else [], "used": sorted(used)})
fixture["captions"] = {
    "words": [asdict(word) for word in words],
    "duration": duration,
    "scenes": [{"start": s.start, "layout": str(s.layout), "panels": [{"area": asdict(p.area)} for p in s.panels]} for s in scenes],
    "styles": {name: asdict(style) for name, style in caption_styles.items()},
    "word_edits": [asdict(edit) for edit in word_edits],
    "cue_edits": [[i, asdict(edit)] for i, edit in cue_edits],
    "cases": json.loads(json.dumps(caption_cases)),
}
fixture["match_edits"] = [
    None if found is None else found.at
    for found in match_edits(words, [WordEdit(at=w.start + d) for w, d in [(words[1], 0.0), (words[2], 0.5), (words[4], -0.2), (words[4], -0.4)]])
]

# Text Layers and Shapes.
layers = [
    {"id": "t1", "text": "Halo dunia", "start": 1.0, "secs": 3.0},
    {"id": "t2", "text": "Teks panjang yang dipecah menjadi beberapa baris karena lebarnya terbatas sekali", "start": 0.0, "secs": 40.0,
     "transform": {"x": 300, "y": 400, "scale": 1.3, "rotation": 12.5, "opacity": 0.8},
     "style": {"font": "anton", "size": 96, "tracking": 3, "align": "left", "wrap_width": 600, "stroke_width": 4,
               "plate": {"shape": "strips", "radius": 30, "padding_x": 20, "padding_y": 10},
               "shadow": {"opacity": 0.8, "blur": 6, "distance": 5, "angle": 60}}},
    {"id": "t3", "text": "\n\nBlock 🔥 plate\nkanan\n\n", "start": 2.0, "secs": 5.0,
     "style": {"font": "poppins-black", "align": "right", "fixed_height": 500, "plate": {"shape": "block"}},
     "keys": {"scale": [{"at": 0, "value": 1}, {"at": 2, "value": 2.5}], "x": [{"at": 0, "value": 200}, {"at": 1, "value": 800}]}},
    {"id": "t4", "text": "🔥🔥", "start": 1.0, "secs": 2.0},
    {"id": "t5", "text": "late", "start": 31.0, "secs": 2.0},
    {"id": "t6", "text": "Sangat besar", "start": 0.5, "secs": 1.0, "transform": {"scale": 7.5},
     "style": {"size": 320, "line_height": 2.0, "plate": {"shape": "block", "padding_x": 0}}},
]
shapes = [
    {"id": "s1", "start": 0.0, "secs": 4.0},
    {"id": "s2", "start": 1.0, "secs": 50.0, "transform": {"x": 100.5, "y": 1800, "rotation": 45, "scale": 2},
     "style": {"kind": "arrow", "width": 500, "stroke_width": 10, "shadow": {"opacity": 0.5, "blur": 10, "distance": 3}}},
    {"id": "s3", "start": 2.0, "secs": 3.0, "style": {"kind": "line", "width": 301, "stroke_width": 7}, "keys": {"scale": [{"at": 0, "value": 0.5}, {"at": 1, "value": 3.2}]}},
    {"id": "s4", "start": 1.0, "secs": 3.0, "style": {"kind": "ellipse", "width": 333, "height": 211, "fill": None, "stroke_width": 5, "radius": 0.25}},
]
events = []
for aspect in ["9:16", "16:9"]:
    canvas = canvas_for(aspect)
    for given in layers:
        # As stored (candidates.json) and read back: a default style's numbers validated as floats.
        layer = TypeAdapter(TextLayer).validate_python(dump(TextLayer, TypeAdapter(TextLayer).validate_python(given)))
        event = text_event(layer, 30.0, canvas)
        events.append({"kind": "text", "aspect": aspect, "item": dump(TextLayer, layer), "event": None if event is None else dump(type(event), event)})
    for given in shapes:
        shape = TypeAdapter(Shape).validate_python(dump(Shape, TypeAdapter(Shape).validate_python(given)))
        event = shape_event(shape, 30.0)
        events.append({"kind": "shape", "aspect": aspect, "item": dump(Shape, shape), "event": None if event is None else dump(type(event), event)})
fixture["events"] = json.loads(json.dumps(events))

OUT.write_text(json.dumps(fixture, ensure_ascii=False) + "\n")
print(f"wrote {OUT}")
