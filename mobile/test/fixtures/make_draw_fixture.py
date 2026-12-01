"""Writes draw.json beside it: the drawing half of the backend's renderer (app/renderer.py's Overlays,
Behind Overlays, Adjustment Layers, picture layers, pictures, Logo and ASS script), app/ass.py,
app/grading.py (with Looks, built in and imported) and app/video_effects.py, for Render Plans the
backend's own planner makes, so that test/local-draw.test.mjs checks the phone's port
(src/local/render/rendererDraw.ts, ass.ts, grading.ts, videoEffects.ts) against them.

Run from backend/: uv run python ../mobile/test/fixtures/make_draw_fixture.py
(backend/assets/fonts must hold the fonts; no emoji images, as on the phone.)
"""

import json
import tempfile
from dataclasses import replace
from pathlib import Path

from pydantic import TypeAdapter

from app import ass, grading, video_effects
from app.canvas import CANVASES, PORTRAIT, unscaled
from app.candidates import AdjustmentLayer, BlendMode, Framing, Grade, Overlay, Shape, TextLayer, Transform
from app.looks import ImportedLooks, using_store
from app.planner import MediaInfo, Picture, RenderPlan, SegmentInput, plan_render
from app.renderer import (
    _PictureMatte,
    _adjustment,
    _ass,
    _behind,
    _behind_inputs,
    _behind_parts,
    _behind_slots,
    _corners,
    _edge_distance,
    _faces,
    _hook_motion,
    _hook_phases,
    _keyed_scenes,
    _layer_inputs,
    _logo_overlay,
    _overlay,
    _overlay_inputs,
    _picture,
    _picture_layer,
    _quote_marks,
    _rate,
    _rate_value,
    _shadow,
    _spanned,
    animation_at,
    last_lines,
)
from app.styles import CaptionStyle, DropShadow, HookStyle, WatermarkStyle
from app.transcript import Word
from app.video_source import SourceMetadata

OUT = Path(__file__).with_name("draw.json")
PLAN = TypeAdapter(RenderPlan)
GRADE = TypeAdapter(Grade)
PICTURE = TypeAdapter(Picture)
SOURCE = SourceMetadata(duration=600, fps=30.0, width=1920, height=1080, codec="h264")
NTSC = SourceMetadata(duration=600, fps=29.97, width=1280, height=720, codec="h264")
LOOKS = "/data/looks"
IMG, VID, PNG = "a" * 32, "b" * 32, "c" * 32

texts = "Jadi gue pernah rugi lima ratus juta. Serius? Iya beneran waktu itu umur dua puluh tahun".split()
words, t = [], 0.3
for text in texts:
    words.append(Word(text, round(t, 3), round(t + 0.33, 3)))
    t += 0.41
INFO = {
    IMG: MediaInfo(800, 600, None, False),
    VID: MediaInfo(1280, 720, 30.0, True),
    PNG: MediaInfo(400, 400, None, False),
}
FILES = {IMG: "/media/img1.png", VID: "/media/vid1.mp4", PNG: "/media/png2.png"}


def overlay(**fields) -> Overlay:
    return TypeAdapter(Overlay).validate_python(fields)


def text_layer(**fields) -> TextLayer:
    return TypeAdapter(TextLayer).validate_python(fields)


def shape(**fields) -> Shape:
    return TypeAdapter(Shape).validate_python(fields)


def adjustment(**fields) -> AdjustmentLayer:
    return TypeAdapter(AdjustmentLayer).validate_python(fields)


def styled(model, **fields):
    """A style dataclass validated as the backend's presets are, its enums enums."""
    return TypeAdapter(model).validate_python(fields)


def effect(effect_id: str, **params) -> dict:
    return {"id": effect_id, "params": params, "enabled": True}


soft = DropShadow(colour="#112233", opacity=0.8, blur=12.0, distance=8.0, angle=60.0)
plain = DropShadow(colour="#000000", opacity=1.0, distance=6 * 2**0.5, angle=45.0)

plans: dict[str, RenderPlan] = {}
plans["captions"] = plan_render(
    0, 9, SOURCE, words=words, hook="Gue rugi *lima ratus juta* dalam semalam", hook_kicker="Kisah nyata",
    watermark_style=styled(WatermarkStyle, kind="text", text="@kanal", size=60, opacity=0.7), canvas=PORTRAIT,
)
plans["box"] = plan_render(
    0, 9, SOURCE, words=words, hook="Strip satu dua tiga empat lima enam tujuh delapan",
    caption_style=styled(CaptionStyle, highlight="box", padding_x=14.0, padding_y=6.0, radius=10.0, shadow=soft, tracking=2.5, max_lines=2),
    hook_style=styled(HookStyle, shape="strips", border=4, animation_in="pop", animation_out="slide", shadow=soft, quote=True, size=72, tracking=1.5),
    hook_kicker="Baru", canvas=PORTRAIT,
)
plans["plain"] = plan_render(
    0, 9, SOURCE, words=words, hook="Panel *hook* di sini",
    caption_style=styled(CaptionStyle, highlight="none", uppercase=False, shadow=plain, outline=3),
    hook_style=styled(HookStyle, panel=True, border=6, animation_in="slide", animation_out="fade", quote=True, quote_place="top", shadow=plain, outline=2),
    canvas=PORTRAIT,
)
plans["fade"] = plan_render(
    0, 9, SOURCE, words=words, hook="Fade saja", hook_style=styled(HookStyle, animation_in="fade", animation_out="fade", box_opacity=0.0, outline=4),
    caption_style=styled(CaptionStyle, shadow=soft, outline=0), canvas=CANVASES["1:1"],
)
look_grade = Grade(adjust=Grade().adjust, look="cinematic-moody", intensity=60.0)
plans["overlays"] = plan_render(
    0, 12, SOURCE,
    watermark_style=styled(WatermarkStyle, kind="logo", logo="ab12cd34", size=120, opacity=0.65, position="bottom_left"), logo_size=(300, 100),
    overlays=[
        overlay(id="00000001", media=IMG, start=0.5, secs=4, transform={"x": 300, "y": 500, "scale": 0.4, "rotation": 15, "opacity": 0.8},
                crop={"left": 0.1, "top": 0.05}, radius=0.1, border={"width": 6, "colour": "#FF00AA"}, shadow={"blur": 20, "x": 4, "y": 10, "opacity": 0.4}),
        overlay(id="00000002", media=VID, start=1.0, secs=5, offset=2.5, speed=1.5, transform={"scale": 0.5, "flip_h": True},
                blend="multiply", grade={"adjust": {"contrast": 20, "temperature": 7200, "vignette": 30}, "look": None, "intensity": 100},
                video_effects=[effect("glow", amount=60.0), effect("chroma-key", color="#00B140", similarity=30.0, softness=10.0, spill=50.0)]),
        overlay(id="00000003", media=PNG, start=2.0, secs=3, video_effects=[effect("film-grain", amount=12.0)], transform={"x": 700, "y": 1500, "scale": 0.7}),
        overlay(id="00000004", media=IMG, start=3.0, secs=2.5, animation_in="pop", animation_out="slide", blend="screen",
                keys={"x": [{"at": 0, "value": 200}, {"at": 2, "value": 800}]}),
        overlay(id="00000005", media=VID, start=7.0, secs=4, transform={"scale": 0.3, "y": 400}, blend="lighten"),
        overlay(id="00000006", media="d"*32, start=1.0, secs=2),
    ],
    media_info=INFO, grade=look_grade, canvas=PORTRAIT,
)
plans["layers"] = plan_render(
    0, 10, SOURCE, words=words, hook="Di atas lapisan",
    text_layers=[
        text_layer(id="000000a1", text="Halo dunia", start=0.5, secs=4, transform={"x": 540, "y": 700, "rotation": 10}),
        text_layer(id="000000a2", text="Kedua baris\nyang panjang", start=2.0, secs=5, transform={"x": 301, "y": 1201},
                   style={"size": 72, "plate": {"kind": "block", "colour": "#000000"}}),
        text_layer(id="000000a3", text="animasi", start=1.0, secs=3, animation_in="fade", animation_out="pop"),
    ],
    shapes=[
        shape(id="000000b1", start=0, secs=6, transform={"x": 200, "y": 300}, style={"kind": "ellipse", "width": 200, "height": 120}),
        shape(id="000000b2", start=1, secs=3, transform={"x": 900, "y": 1600, "rotation": 30}),
    ],
    adjustment_layers=[
        adjustment(id="000000c1", start=1.0, secs=4.0, grade={"adjust": {"saturation": -50, "exposure": 0.5}, "look": None, "intensity": 100}, strength=60, fade_in=0.5, fade_out=1.0),
        adjustment(id="000000c2", start=5.5, secs=3.0, video_effects=[effect("gaussian-blur", radius=12.0), effect("bloom-pulse", amount=50.0, speed=2.0)]),
        adjustment(id="000000c3", start=0.0, secs=2.0),
    ],
    grade=Grade(adjust=replace(Grade().adjust, sharpen=40.0, fade=20.0, tint=15.0)), canvas=PORTRAIT,
)
small = Framing(transform=Transform(x=540, y=960, scale=0.6))
plans["behind"] = plan_render(
    0, 12, SOURCE,
    main_track=[
        SegmentInput(0, 6, media=VID, width=1280, height=720, framing=small, id="m1"),
        SegmentInput(10, 16, id="m2"),
        SegmentInput(1, 5, media=VID, width=1280, height=720, framing=Framing(transform=Transform(x=540, y=960, scale=0.5, rotation=10)), id="m3"),
    ],
    overlays=[
        overlay(id="000000d1", media=IMG, start=0.5, secs=4, behind=True, transform={"scale": 0.8}),
        overlay(id="000000d2", media=VID, start=3.0, secs=10, offset=1.0, behind=True, transform={"scale": 1.2}, blend="darken"),
        overlay(id="000000d3", media=VID, start=12.0, secs=3, behind=True),
    ],
    media_info=INFO, canvas=PORTRAIT,
)
plans["ntsc"] = plan_render(0, 6, NTSC, words=words, hook="Frame rate", fps=29.97, overlays=[
    overlay(id="000000e1", media=PNG, start=0, secs=3, video_effects=[effect("film-grain", amount=8.0)]),
], media_info=INFO, canvas=CANVASES["16:9"])

# An Imported Look's tables, at full and mixed intensities.
CUBE = "LUT_3D_SIZE 2\n" + "\n".join(
    f"{min(1, r * 0.9 + 0.05):.6f} {g * 0.8:.6f} {min(1, b + 0.1):.6f}" for b in (0, 1) for g in (0, 1) for r in (0, 1)
) + "\n"


def picture_outputs(plan: RenderPlan) -> dict:
    frame = unscaled((plan.width, plan.height))
    rate = _rate_value(plan)
    inputs, laid = _overlay_inputs(plan, FILES, 3, {})
    overlays = [
        {"number": each.number, "place": each.place, "chain": _overlay(each.event, "[below]", f"[over{i}]", each.number, i, None, rate, None, frame=frame)}
        for i, each in enumerate(laid)
    ]
    behind_inputs, behind = _behind_inputs(plan, FILES, 20, {})
    behind_chains = {
        f"{kind}:{place}": {
            "laid": [[part.number, part.place] for part in parts],
            "chain": _behind(plan, parts, "[bg]", "[bo]", f"behind{place}"),
        }
        for (kind, place), parts in behind.items()
    }
    pictures = {event.image: f"/pictures/{event.image}" for event in plan.picture_layers}
    layer_inputs, written = _layer_inputs(plan, pictures, 30, {})
    layers = [_picture_layer(event, "[c]", f"[with_layer{i}]", number, i) for i, (event, number, _) in enumerate(written)]
    adjustments = [_adjustment(event, "[j]", f"[adjusted{i}]", i, (plan.width, plan.height), rate) for i, event in enumerate(plan.adjustment_layers)]
    logo = _logo_overlay(plan.watermark, "[joined]", "[marked]", 2) if plan.watermark is not None and plan.watermark.kind == "logo" else None
    animations = [
        [animation_at(event, event, at) for at in (event.start, event.start + 0.1, (event.start + event.end) / 2, event.end - 0.05)]
        for event in plan.overlays
    ]
    return {
        "rate": _rate(plan),
        "rate_value": rate,
        "overlay_inputs": inputs,
        "overlays": overlays,
        "behind_slots": [[f"{kind}:{place}", start, end] for (kind, place), start, end in _behind_slots(plan)],
        "behind_parts": [len(_behind_parts(plan))],
        "behind_inputs": behind_inputs,
        "behind": behind_chains,
        "layer_inputs": layer_inputs,
        "layers": layers,
        "adjustments": adjustments,
        "logo": logo,
        "grade": grading.grade_filters(plan.grade),
        "grade_alpha": grading.grade_filters(plan.grade, alpha="g"),
        "grade_enable": grading.grade_filters(plan.grade, enable="between(t\\,1.000\\,2.000)"),
        "faces": sorted(_faces(plan)),
        "keyed_scenes": sorted(_keyed_scenes(plan)),
        "animations": animations,
    }


cases = []
with tempfile.TemporaryDirectory() as folder:
    store = ImportedLooks(Path(folder))
    with using_store(store):
        imported = store.add(CUBE.encode(), "Teal.cube")
        cases_grades = [
            Grade(),
            Grade(adjust=replace(Grade().adjust, exposure=1.0, contrast=30.0, highlights=-20.0, shadows=15.0, whites=10.0, blacks=-10.0)),
            Grade(adjust=replace(Grade().adjust, temperature=4000.0, saturation=40.0, vignette=50.0)),
            Grade(look="film-warm-stock", intensity=100.0),
            Grade(adjust=replace(Grade().adjust, brightness=25.0), look="bw-noir", intensity=35.0),
            Grade(look=imported.id, intensity=100.0),
            Grade(adjust=replace(Grade().adjust, sharpen=50.0), look=imported.id, intensity=42.5),
            Grade(look="no-such-look", intensity=80.0),
            Grade(adjust=replace(Grade().adjust, vignette=20.0), look="retro-sepia", intensity=0.0),
        ]
        grades = []
        for grade in cases_grades:
            outputs = [grading.grade_filters(grade), grading.grade_filters(grade, alpha="x"), grading.grade_filters(grade, enable="gte(t\\,2)")]
            grades.append({"grade": GRADE.dump_python(grade, mode="json"), "filters": [o.replace(folder, LOOKS) for o in outputs]})
        tables = {path.name: path.read_text() for path in sorted(Path(folder).glob("*@*.cube"))}
        own_table = (Path(folder) / f"{imported.id}.cube").read_text()
        for name, plan in plans.items():
            cases.append({
                "name": name,
                "plan": PLAN.dump_python(plan, mode="json"),
                "ass": _ass(plan),
                **{key: json.loads(json.dumps(value).replace(folder, LOOKS)) for key, value in picture_outputs(plan).items()},
            })

effects_cases = []
stacks = [
    [effect("gaussian-blur", radius=10.0), effect("motion-blur", length=18.0, angle=-30.0)],
    [effect("motion-blur", length=7.5, angle=45.0), effect("pixelate", size=16.5)],
    [effect("chromatic-aberration", shift=4.0), effect("fisheye", strength=50.0)],
    [effect("glow", amount=45.0), effect("bloom-pulse", amount=50.0, speed=2.0)],
    [effect("posterize", levels=4.0), effect("film-grain", amount=12.0)],
    [effect("chroma-key", color="#00B140", similarity=30.0, softness=10.0, spill=50.0)],
    [effect("chroma-key", color="#808080", similarity=5.0, softness=0.0, spill=0.0)],
    [effect("luma-key", threshold=10.0, softness=10.0, invert=0.0), effect("pixelate", size=3.0)],
    [effect("luma-key", threshold=80.0, softness=5.0, invert=1.0)],
    [{**effect("gaussian-blur", radius=3.0), "enabled": False}],
]
STACK = TypeAdapter(list[video_effects.VideoEffect])
for stack in stacks:
    checked = video_effects.checked_video_effects(STACK.validate_python(stack), "it", keyed=True)
    for size, enable, clock, frame in [
        ((1080, 1920), None, video_effects.Clock(), (1080, 1920)),
        ((641, 359), "between(t\\,1.000\\,3.000)", video_effects.Clock(2.5, 0.75), (1080, 1920)),
        ((1920, 1080), None, video_effects.Clock(rate=1 / 1.5), (1920, 1080)),
    ]:
        effects_cases.append({
            "stack": STACK.dump_python(checked, mode="json"),
            "size": size, "enable": enable, "clock": [clock.start, clock.rate], "frame": frame,
            "chain": video_effects.video_effect_chain(checked, size, enable, "fx", clock, frame=frame),
            "scaled": STACK.dump_python(video_effects.scaled_effects(checked, 1.37), mode="json"),
            "timed": video_effects.changes_with_time(checked),
        })

drawings = ["m 0 0 l 100 0 l 100 50 l 0 50", "m 10 0 l 90 0 b 95 0 100 5 100 10 l 100 40 b 100 45 95 50 90 50 l 0 50"]
pictures = []
pic = Picture(
    crop=plans["overlays"].overlays[0].picture.crop,
    item_size=(800, 600), width=480, height=360, centre=(321.5, 777.25), rotation=-12.5, flip_h=True, flip_v=False, opacity=0.75,
    bounds=plans["overlays"].overlays[0].picture.bounds, radius=24.0,
    border=plans["overlays"].overlays[0].picture.border, shadow=plans["overlays"].overlays[0].picture.shadow,
)
for cut in [None, _PictureMatte("[9:v]trim=start=0.5", 3.5, False), _PictureMatte("[9:v]", 0.0, True)]:
    for blend, spanned in [("normal", None), ("add", (1.0, 4.0, 30.0)), ("darken", (30.0, 34.0, 25.0))]:
        pictures.append({
            "picture": PICTURE.dump_python(pic, mode="json"),
            "cut": None if cut is None else [cut.read, cut.feather, cut.own],
            "blend": blend, "spanned": spanned,
            "chain": _picture(pic, "[3:v]", "[below]", "[out]", "layer3", ",setpts=PTS", "enable='x'", "eq=1", BlendMode(blend), "enable='x'", spanned, cut),
        })

helpers = {
    "filter_value": [ass.filter_value(v) for v in ["/a/b c/d.ass", "it's: [x],y;z\\w", "C:\\fonts"]],
    "ass_filter": ass.ass_filter(Path("/tmp/x y/.clip.part.ass"), Path("/tmp/x y/.clip.part.fonts")),
    "ass_time": [ass.ass_time(v) for v in [0, 0.004, 0.005, 0.015, 1.234, 59.995, 61.5, 3599.999, 3725.25, 36000.0]],
    "ass_alpha": [ass.ass_alpha(v) for v in [0, 0.5, 0.6, 1, 0.001, 0.998]],
    "style_colour": [ass.style_colour("#12abEF"), ass.style_colour("#FF9F0A", 0.4)],
    "rounded_box": [ass.rounded_box(*a) for a in [(100, 50, 10), (333, 87, 43.5), (20.5, 10.25, 0)]],
    "moved": [ass.moved_drawing(d, 4, 7.5) for d in drawings],
    "reversed": [ass.reversed_drawing(d) for d in drawings],
    "spacing": [ass.spacing(v) for v in [0, 2.5, -1.0, 3.0]],
    "shadow_tags": [ass.shadow_tags(soft, 0), ass.shadow_tags(soft, 4), ass.shadow_tags(plain, 2)],
    "text": ass.ass_text("a\\b{c}d"),
    "quote_marks": [_quote_marks(w) for w in (88, 120, 57)],
    "corners": _corners(pic, "n"),
    "edge": [_edge_distance(481, 359, 12.5), _edge_distance(100, 100, 0)],
    "shadow": [_shadow(pic.shadow, "s")],
    "spanned": [_spanned(*a) for a in [(0.0, 2.0, "x", 30.0), (5.5, 9.25, "y", 29.97002997002997)]],
    "phases": [_hook_phases(plans["box"].hook, plans["box"].hook_style, 0.16), _hook_phases(plans["plain"].hook, plans["plain"].hook_style)],
    "motion": [
        _hook_motion(phase, 200, 540.5, 812.25, fmt, alpha, style, tag)
        for phase in ("fade", "in", "hold", "out")
        for fmt in ("g", ".1f")
        for alpha, tag in ((None, "\\alpha"), ("&H66&", "\\3a"))
        for style in (plans["box"].hook_style, plans["plain"].hook_style, plans["fade"].hook_style)
    ],
    "last_lines": [last_lines("a\nb\r\nc\n\nd\n  "), last_lines("only"), last_lines("1\n2\n3\n4\n5", 2)],
}

OUT.write_text(json.dumps({
    "looks": LOOKS, "imported": {"id": imported.id, "cube": CUBE, "own": own_table, "tables": tables},
    "grades": grades, "plans": cases, "effects": effects_cases, "pictures": pictures, "helpers": helpers,
}, indent=1, ensure_ascii=False) + "\n")
print(f"wrote {OUT}")
