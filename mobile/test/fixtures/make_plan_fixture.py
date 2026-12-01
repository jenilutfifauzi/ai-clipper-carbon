"""Writes plan.json beside it: the backend's Render Plans (planner.plan_render) of fixture Clips, with
the inputs each was planned from, for test/local-plan.test.mjs to check the phone's port
(src/local/render/planner.ts) against: one range and Segments (Speed, Reverse, Freeze frames,
Transitions, a video's), Layouts by faces (Track, Split, Split 3, Blur), Manual and keyed Scenes,
portrait Sources, Overlays, music and ducking, Background removal, the Watermark, other Canvases.

Run from backend/: uv run python ../mobile/test/fixtures/make_plan_fixture.py
"""

import json
from pathlib import Path

from pydantic import TypeAdapter

from app.candidates import (
    AdjustmentLayer,
    Background,
    BackgroundRemoval,
    CueEdit,
    Framing,
    Keys,
    Layout,
    LayoutOverride,
    MusicClip,
    Overlay,
    Shape,
    TextLayer,
    WordEdit,
)
from app.canvas import canvas_for
from app.planner import FrameFaces, Join, MediaInfo, RenderPlan, Scene, SegmentInput, plan_render
from app.styles import CaptionStyle, HookStyle, WatermarkStyle
from app.transcript import Word
from app.transition_kinds import TransitionKind, TransitionSound
from app.video_source import SourceMetadata

OUT = Path(__file__).with_name("plan.json")
dump = lambda kind, value: TypeAdapter(kind).dump_python(value, mode="json")
load = lambda kind, value: TypeAdapter(kind).validate_python(value)

WIDE = SourceMetadata(120.0, 30.0, 1920, 1080, "h264")
WIDE_NTSC = SourceMetadata(90.0, 29.97, 1920, 1080, "h264")
TALL = SourceMetadata(60.0, 30.0, 1080, 1920, "h264")

texts = "Jadi gue pernah rugi lima ratus juta. Serius? Iya beneran, waktu itu umur dua puluh. Terus gue bangkit lagi pelan pelan.".split()
words, t = [], 0.4
for text in texts:
    words.append(Word(text, round(t, 3), round(t + 0.4, 3)))
    t += 0.5 + (0.9 if text.endswith((".", "?")) else 0)

ease = [0.42, 0.0, 0.58, 1.0]


def J(kind: str, secs: float, sound: str = "linear", *rest) -> Join:
    return Join(TransitionKind(kind), secs, TransitionSound(sound), *rest)


def face(x: float, y: float, size: float = 180.0) -> dict:
    return {"x": x, "y": y, "width": size, "height": size * 1.2, "score": 0.9}


def frames(start: float, end: float, *tracks: tuple[float, float, float]) -> list[dict]:
    """Sampled frames every 0.1 s, each face moving from x0 to x1 at height y."""
    found, at = [], start
    while at < end - 1e-9:
        share = (at - start) / (end - start)
        found.append({"at": round(at, 3), "faces": [face(x0 + (x1 - x0) * share, y) for x0, x1, y in tracks]})
        at += 0.1
    return found


media_info = {
    "a" * 32: MediaInfo(1280, 720, 40.0, True),
    "b" * 32: MediaInfo(800, 800, None, False),
    "c" * 32: MediaInfo(0, 0, 200.0, True),
    "d" * 32: MediaInfo(720, 1280, 25.0, False),
}
VIDEO, IMAGE, SONG, PORTRAIT_VIDEO = "a" * 32, "b" * 32, "c" * 32, "d" * 32

manual_framing = {"transform": {"x": 500, "y": 900, "scale": 1.4, "rotation": 5}, "crop": {"left": 0.1}, "background": {"kind": "colour", "colour": "#112233"}}
keys = {"x": [{"at": 0, "value": 300}, {"at": 1.5, "value": 700, "ease": ease}], "scale": [{"at": 0.5, "value": 1.0}, {"at": 3.0, "value": 2.5}]}

overlays = [
    {"id": "o1", "media": VIDEO, "start": 1.0, "secs": 6.0, "offset": 2.0, "volume": 0.8, "radius": 0.1,
     "border": {"width": 6, "colour": "#FF0000"}, "shadow": {}, "transform": {"x": 700, "y": 500, "scale": 0.6, "rotation": 12},
     "crop": {"left": 0.05, "right": 0.1}, "animation_in": "pop", "speed": 1.25},
    {"id": "o2", "media": IMAGE, "start": 0.5, "secs": 30.0, "keys": keys, "transform": {"x": 540, "y": 960, "scale": 0.5, "flip_h": True},
     "video_effects": [{"id": "gaussian-blur", "params": {"radius": 10}, "enabled": True}, {"id": "motion-blur", "params": {"length": 7, "angle": 30}, "enabled": False}], "blend": "screen"},
    {"id": "o3", "media": VIDEO, "start": 3.0, "secs": 4.0, "behind": True, "reverse": True, "keys": {"volume": [{"at": 0, "value": 0.5}, {"at": 2, "value": 1.0}]},
     "background_removal": {"feather": 6}},
    {"id": "o4", "media": "e" * 32, "start": 1.0, "secs": 2.0},
    {"id": "o5", "media": IMAGE, "start": 2.0, "secs": 3.0, "transform": {"x": 100, "y": 100, "scale": 3.0}},
]
music = [
    {"id": "m1", "media": SONG, "start": 0.0, "secs": 40.0, "offset": 5.0, "volume": 0.6, "fade_in": 1.0, "fade_out": 2.0, "duck": -12.0},
    {"id": "m2", "media": None, "start": 2.0, "secs": 5.0, "offset": 30.0, "speech": False, "speed": 1.5},
    {"id": "m3", "media": SONG, "start": 4.0, "secs": 3.0, "offset": 199.0, "speech": True},
    {"id": "m4", "media": SONG, "start": 6.0, "secs": 8.0, "reverse": True, "keys": {"volume": [{"at": 0, "value": 1}, {"at": 4, "value": 0.2, "ease": ease}]}, "muted": True},
]
adjustment_layers = [
    {"id": "a1", "start": 1.0, "secs": 100.0, "grade": {"adjust": {"saturation": 20}}, "strength": 80, "fade_in": 10.0, "fade_out": 1.0},
    {"id": "a2", "start": 500.0, "secs": 1.0, "grade": {}}, {"id": "a3", "start": 23.5, "secs": 9.0, "grade": {}, "fade_in": 4, "fade_out": 4},
]

cases = []


def case(name: str, start: float, end: float, source: SourceMetadata, aspect: str = "9:16", **options) -> None:
    canvas = canvas_for(aspect)
    kinds = {
        "scenes": list[Scene], "faces": list[FrameFaces], "main_track": list[SegmentInput], "overlays": list[Overlay],
        "music": list[MusicClip], "layout_overrides": list[LayoutOverride], "adjustment_layers": list[AdjustmentLayer],
        "framing": Framing, "word_edits": list[WordEdit], "cue_edits": list[CueEdit], "words": list[Word],
        "music_words": dict[str, list[Word]], "text_layers": list[TextLayer], "shapes": list[Shape],
        "caption_style": CaptionStyle, "hook_style": HookStyle, "watermark_style": WatermarkStyle,
    }
    given = {key: load(kinds[key], value) if key in kinds and key != "main_track" else value for key, value in options.items()}
    if "layout" in given:
        given["layout"] = Layout(given["layout"])
    given.setdefault("media_info", media_info)
    plan = plan_render(start, end, source, canvas=canvas, **given)
    json_options = {
        key: (dump(kinds[key], value) if key in kinds else value)
        for key, value in given.items() if key not in ("media_info", "layout")
    }
    json_options["media_info"] = dump(dict[str, MediaInfo], given["media_info"])
    if "layout" in given:
        json_options["layout"] = given["layout"].value
    cases.append({
        "name": name, "start": start, "end": end, "source": dump(SourceMetadata, source), "aspect": aspect,
        "options": json_options, "plan": dump(RenderPlan, plan),
    })


def segment(start: float, end: float, **fields) -> SegmentInput:
    for key, kind in (("scenes", list[Scene]), ("faces", list[FrameFaces]), ("layout_overrides", list[LayoutOverride]), ("framing", Framing),
                      ("background_removal", BackgroundRemoval), ("background", Background), ("word_edits", list[WordEdit]), ("words", list[Word])):
        if key in fields and fields[key] is not None:
            fields[key] = load(kind, fields[key])
    if "keys" in fields:
        fields["keys"] = load(Keys, fields["keys"])
    return SegmentInput(start, end, **fields)


def track(name: str, inputs: list[SegmentInput], source: SourceMetadata = WIDE, aspect: str = "9:16", **options) -> None:
    starts = [given.start for given in inputs if given.media is None]
    ends = [given.end for given in inputs if given.media is None]
    case(name, min(starts or [0.0]), max(ends or [1.0]), source, aspect, main_track=inputs, **options)


scenes = [{"start": 0, "end": 3.2}, {"start": 3.2, "end": 3.5}, {"start": 3.5, "end": 8.0}, {"start": 8.0, "end": 15.0}, {"start": 15.0, "end": 20.0}]
two = frames(3.5, 8.0, (400, 760, 300), (1500, 1150, 320))
one = frames(0.0, 3.5, (400, 1400, 300))
three = frames(8.0, 15.0, (300, 330, 300), (900, 920, 310), (1500, 1480, 300))
none_seen = frames(15.0, 20.0)

# ---- One range ----
case("unanalysed", 10.0, 30.0, WIDE)
case("scenes no faces", 10.0, 30.0, WIDE, scenes=scenes)
case("faces auto", 0.0, 20.0, WIDE, scenes=scenes, faces=one + two + three + none_seen)
case("faces split3", 0.0, 20.0, WIDE, scenes=scenes, faces=one + two + three + none_seen, layout="split3")
case("faces split forced", 0.0, 20.0, WIDE, scenes=scenes, faces=one + two + three + none_seen, layout="split")
case("faces blur 16:9", 0.0, 20.0, WIDE, aspect="16:9", scenes=scenes, faces=one + two + three)
case("faces 1:1", 0.0, 20.0, WIDE, aspect="1:1", scenes=scenes, faces=one + two + three)
case("faces 4:5 ntsc", 0.0, 20.0, WIDE_NTSC, aspect="4:5", scenes=scenes, faces=one + two + three + none_seen)
case("overrides", 0.0, 20.0, WIDE, scenes=scenes, faces=one + two + three, layout_overrides=[
    {"at": 1.0, "layout": "blur"},
    {"at": 4.0, "layout": "manual", "framing": manual_framing, "keys": {"x": [{"at": 0.2, "value": 200}, {"at": 2.0, "value": 900, "ease": ease}, {"at": 40, "value": 5}], "rotation": [{"at": 0, "value": 0}, {"at": 3, "value": 400}]}},
    {"at": 9.0, "layout": "track"},
    {"at": 16.0, "layout": "manual", "framing": {"transform": {"scale": 1.2}}},
])
case("manual candidate", 0.0, 12.0, WIDE, layout="manual", framing=manual_framing, scenes=scenes)
case("manual image bg", 0.0, 12.0, WIDE, layout="manual", framing={"transform": {"scale": 0.7}, "background": {"kind": "image", "image": IMAGE}})
case("portrait 9:16", 2.0, 14.0, TALL, scenes=scenes)
case("portrait 16:9", 2.0, 14.0, TALL, aspect="16:9", scenes=scenes)
case("portrait manual override", 0.0, 14.0, TALL, scenes=scenes, layout_overrides=[{"at": 5.0, "layout": "manual", "framing": manual_framing}])
case("overlays music", 0.0, 24.0, WIDE, overlays=overlays, music=music, words=[w.__dict__ for w in words], captioned=False,
     music_words={"m2": [{"text": "hi", "start": 0.3, "end": 0.9}]}, adjustment_layers=adjustment_layers, source_volume=0.8,
     watermark_style={"kind": "logo", "logo": "f" * 32, "position": "bottom_left", "size": 120}, logo_size=[400, 100], fps=25)
case("logo custom", 0.0, 10.0, WIDE, watermark_style={"kind": "logo", "logo": "f" * 32, "position": "custom", "x": 1000, "y": 100, "size": 480}, logo_size=[900, 200], aspect="1:1")
case("logo top", 0.0, 10.0, WIDE, watermark_style={"kind": "logo", "logo": "f" * 32, "position": "top", "size": 90}, logo_size=[90, 90], aspect="4:5")
case("logo missing", 0.0, 10.0, WIDE, watermark_style={"kind": "logo", "logo": "f" * 32, "position": "middle"})

# ---- Segments ----
track("segments", [
    segment(10.0, 16.0, scenes=[{"start": 0, "end": 2.5}, {"start": 2.5, "end": 6}], words=[{"text": "a", "start": 0.5, "end": 0.9}], id="s1", fade_in=0.5, fade_out=8),
    segment(20.0, 26.0, speed=1.5, id="s2", join=J("fade", 1.0), keys={"volume": [{"at": 0, "value": 1}, {"at": 2, "value": 0.3}]}, pitch=True),
    segment(30.0, 36.0, reverse=True, id="s3", scenes=[{"start": 0, "end": 4}], faces=frames(0, 6, (600, 1100, 300)), join=J("wipeleft", 0.4, "equal_power", 0.5)),
    segment(33.0, 33.0, hold=1.2, id="s4", analysed=(30.0, 36.0), scenes=[{"start": 0, "end": 4}], faces=frames(0, 6, (600, 1100, 300))),
    segment(0.0, 5.0, media=VIDEO, width=1280, height=720, id="s5", framing={"transform": {"scale": 1.5}}, keys={"scale": [{"at": 0, "value": 1}, {"at": 4, "value": 3}]}, join=J("dipcolour", 0.5, "cut", None, "#FF00FF")),
    segment(2.0, 6.0, media=PORTRAIT_VIDEO, width=720, height=1280, id="s6", silent=True, volume=0.5, framing={"transform": {"scale": 1.0}, "background": {"kind": "colour", "colour": "#000000"}}),
    segment(40.0, 50.0, id="s7", background_removal={"feather": 8}, background={"kind": "colour", "colour": "#00FF00"}, layout_overrides=[{"at": 1.0, "layout": "manual", "framing": manual_framing, "keys": keys}]),
    segment(44.0, 48.0, id="s8", speed=2.0, layout_overrides=[{"at": 0.0, "layout": "manual", "framing": manual_framing, "keys": keys}]),
    segment(48.0, 52.0, id="s9", reverse=True, speed=0.5, layout_overrides=[{"at": 0.0, "layout": "manual", "framing": manual_framing, "keys": keys}]),
    segment(46.0, 46.0, hold=0.7, id="s10", analysed=(40.0, 50.0), layout_overrides=[{"at": 1.0, "layout": "manual", "framing": manual_framing, "keys": keys}]),
], overlays=overlays[:3], music=music[:2], captioned=False)
track("segments resampled", [
    segment(10.0, 16.0, id="s1"),
    segment(20.0, 26.0, speed=1.5, id="s2", join=J("fade", 1.0)),
    segment(22.0, 22.0, hold=0.33, id="s3"),
    segment(0.0, 5.0, media=VIDEO, width=1280, height=720, id="s4", join=J("slideup", 0.77), background_removal={"feather": 4}),
], source=WIDE_NTSC, fps=24.0, captioned=False)
track("segments 1:1 media", [
    segment(0.0, 5.0, media=VIDEO, width=1280, height=720, id="s1", framing={"transform": {"x": 540, "y": 540, "scale": 2.0}},
            keys={"x": [{"at": 0, "value": 200}, {"at": 5, "value": 900}]}),
    segment(5.0, 9.0, media=VIDEO, width=1280, height=720, id="s2", framing={"transform": {"x": 540, "y": 540, "scale": 1.0}},
            keys={"opacity": [{"at": 0, "value": 1}, {"at": 1, "value": 0.5}]}),
], aspect="1:1", captioned=False)


# ---- With text (each Text Layer's style given, as one read from a saved Candidate is: a default
# TextStyle() keeps its int size 80, which a stored one never has) ----
# ---- With text: captions, the hook, Text Layers, Shapes and a text Watermark (plannerText.ts's) ----
word_dicts = [w.__dict__ for w in words]
case("captions hook text", 0.0, 24.0, WIDE, scenes=scenes, faces=one + two + three, words=word_dicts,
     word_edits=[{"at": 2.0, "text": "GUE", "break_before": False}, {"at": 6.1, "text": None, "break_before": True}],
     cue_edits=[{"at": 7.3, "media": None, "shift": 0.2, "start_delta": 0, "end_delta": 0.1, "join": False}, {"at": 90.0, "media": None, "shift": 0, "start_delta": 0, "end_delta": 0, "join": False}],
     hook="Rugi lima ratus juta, serius", hook_kicker="KISAH NYATA", hook_start=0.5, hook_secs=4.0,
     text_layers=[{"id": "t1", "text": "Halo dunia\nbaris dua", "start": 1.0, "secs": 5.0, "transform": {"x": 540, "y": 700, "rotation": 8}, "style": {"size": 72}},
                  {"id": "t2", "text": "Keyed", "start": 2.0, "secs": 40.0, "keys": {"y": [{"at": 0, "value": 300}, {"at": 2, "value": 900}]}, "animation_in": "slide", "style": {"size": 80}}],
     shapes=[{"id": "sh1", "start": 0.0, "secs": 3.0, "transform": {"x": 300, "y": 400}}],
     watermark_style={"kind": "text", "text": "@akun.panjang", "position": "top_right", "size": 40})
track("segments captioned", [
    segment(10.0, 16.0, words=[{"text": "satu", "start": 0.5, "end": 0.9}, {"text": "dua", "start": 1.2, "end": 1.6}, {"text": "tiga", "start": 5.5, "end": 5.9}], id="s1",
            word_edits=[{"at": 1.4, "text": "DUA!", "break_before": False}]),
    segment(20.0, 26.0, speed=1.5, id="s2", join=J("fade", 1.0), words=[{"text": "empat", "start": 0.1, "end": 0.5}, {"text": "lima", "start": 2.0, "end": 2.4}]),
    segment(30.0, 36.0, reverse=True, id="s3", words=[{"text": "enam", "start": 1.0, "end": 1.4}]),
    segment(0.0, 5.0, media=VIDEO, width=1280, height=720, id="s4", words=[{"text": "tujuh", "start": 1.0, "end": 1.5}], muted=True),
], cue_edits=[{"at": 21.4, "media": None, "shift": 0.3, "start_delta": 0, "end_delta": 0, "join": False}],
   music=[{"id": "m1", "media": SONG, "start": 0.0, "secs": 15.0, "duck": -10.0}], hook="Hook segments", watermark_style={"kind": "text", "text": "wm", "position": "custom", "x": 200, "y": 1800})

OUT.write_text(json.dumps({"cases": cases}, indent=1) + "\n")
print(f"wrote {len(cases)} cases to {OUT}")
