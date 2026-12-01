"""Writes pictures.json beside it: picture layers' layouts (planner.text_event / shape_event), their ASS
scripts and names (app/layer_pictures.py) and a hash of the RGBA pixels the backend rasterises from them
with the local ffmpeg, for test/local-pictures.test.mjs to check the phone's port against. Also Shapes'
figure drawings at several insets, Filmstrip/Peaks commands and Peaks folding (app/derived.py), the
proxy and still commands (app/preview.py) and Retimed copies' names and commands (app/retimed.py).

Run from backend/: uv run python ../mobile/test/fixtures/make_pictures_fixture.py
"""

import hashlib
import json
import math
import shutil
from dataclasses import asdict, replace
from pathlib import Path

import numpy as np
from pydantic import TypeAdapter

from app import derived, layer_pictures, preview, retimed
from app.candidates import DropShadow, Plate, Shape, ShapeKind, ShapeStyle, TextLayer, TextStyle, Transform
from app.canvas import canvas_for
from app.config import PreviewTuning
from app.fonts import registry
from app.planner import shape_event, text_event
from app.video_source import SourceMetadata

OUT = Path(__file__).with_name("pictures.json")
FFMPEG = Path(shutil.which("ffmpeg"))
portrait = canvas_for("9:16")

texts = [
    TextLayer("t1", "Halo dunia", 0, 3),
    TextLayer("t2", "Dua baris\nteks panjang di sini", 0, 3, style=TextStyle(size=64, colour="#FFD400", stroke_width=6, stroke_colour="#101010", tracking=4)),
    TextLayer("t3", "Plate {kotak}", 0, 3, style=TextStyle(font="anton", size=90, plate=Plate(shape="block", colour="#2040FF", opacity=0.8, radius=24), shadow=DropShadow(opacity=0.7, blur=8, distance=6, angle=60))),
    TextLayer("t4", "Strip satu\ndua", 0, 3, style=TextStyle(size=50, plate=Plate(shape="strips", colour="#000000", opacity=0.6), shadow=DropShadow(opacity=0.5, blur=0, distance=4))),
    TextLayer("t5", "Besar", 0, 3, transform=Transform(scale=2.5), style=TextStyle(size=40, stroke_width=3)),
]
shapes = [
    Shape("s1", 0, 3, style=ShapeStyle()),
    Shape("s2", 0, 3, style=ShapeStyle(kind=ShapeKind.ELLIPSE, width=300, height=160, fill="#FF0000", stroke_width=12, stroke_colour="#00FF00")),
    Shape("s3", 0, 3, style=ShapeStyle(kind=ShapeKind.TRIANGLE, width=240, height=200, fill=None, stroke_width=10, shadow=DropShadow(opacity=0.8, blur=10, distance=8))),
    Shape("s4", 0, 3, style=ShapeStyle(kind=ShapeKind.PARALLELOGRAM, width=320, height=120, fill="#123456", stroke_width=6, radius=0.0)),
    Shape("s5", 0, 3, style=ShapeStyle(kind=ShapeKind.TRAPEZOID, width=200, height=200, fill="#ABCDEF")),
    Shape("s6", 0, 3, style=ShapeStyle(kind=ShapeKind.LINE, width=400, stroke_width=14, stroke_colour="#FFFFFF")),
    Shape("s7", 0, 3, style=ShapeStyle(kind=ShapeKind.ARROW, width=360, stroke_width=16, stroke_colour="#FF8800", shadow=DropShadow(opacity=0.6, blur=4, distance=5))),
    Shape("s8", 0, 3, style=ShapeStyle(kind=ShapeKind.RECTANGLE, width=300, height=180, radius=0.3, fill="#FFFFFF", stroke_width=20, stroke_colour="#FF00FF"), transform=Transform(scale=1.7)),
    Shape("s9", 0, 3, style=ShapeStyle(kind=ShapeKind.ELLIPSE, width=500, height=60, fill="#00AAFF", stroke_width=25)),
]

# As a Candidate's are, validated: a Text Style's lengths are floats then (TextStyle(size=64) isn't).
texts = [TypeAdapter(TextLayer).validate_python(asdict(t)) for t in texts]
shapes = [TypeAdapter(Shape).validate_python(asdict(s)) for s in shapes]

pictures, faces = [], set()
for event in [*(text_event(t, math.inf, portrait) for t in texts), *(shape_event(s, math.inf) for s in shapes)]:
    layout = event.layout
    pixels = layer_pictures.rasterised(FFMPEG, layout)
    faces |= layout.faces
    pictures.append({
        "kind": "text" if hasattr(layout, "runs") else "shape",
        "layout": json.loads(json.dumps(asdict(layout))),
        "name": layout.name,
        "raster": list(layout.raster),
        "script": layer_pictures.layout_script(layout),
        "pixels": hashlib.sha256(pixels.tobytes()).hexdigest(),
    })

figures = []
for style in [s.style for s in shapes]:
    if style.kind.all_stroke:
        figures.append({"style": json.loads(json.dumps(asdict(style))), "inset": None, "drawing": layer_pictures.line_drawing(style)})
        continue
    for inset in (0, 3, 7.5, 12, 29.5):
        figures.append({"style": json.loads(json.dumps(asdict(style))), "inset": inset, "drawing": layer_pictures.figure_drawing(style, inset)})

rng = np.random.default_rng(7)
pcm = (rng.normal(0, 6000, 48_000 * 2 + 123).clip(-32768, 32767)).astype("<i2").tobytes()
peaks = derived.fold_peaks(pcm)

metadata = SourceMetadata(duration=95.4, width=1920, height=1080, fps=29.97, codec="h264")
tuning = PreviewTuning()
commands = {
    "proxy": preview._command(FFMPEG, Path("/v/in.mov"), metadata, tuning, "libx264", Path("/v/.preview.part.mp4"))[1:],
    "proxy_portrait": preview._command(FFMPEG, Path("/v/in.mov"), replace(metadata, width=720, height=1281), tuning, "h264_videotoolbox", Path("/v/p.mp4"))[1:],
    "strip_outputs": None,
}
s = derived.StripOutputs
strips = derived.strip_outputs("0:v:0", 75.2, Path("/tmp/claude-strips-fixture"))
commands["strip_outputs"] = {"graph": strips.graph, "args": [a if not a.startswith("/") else Path(a).name.split(".")[1] for a in strips.args]}
commands["frames_in"] = [[start, duration, derived.frames_in(start, duration)] for start, duration in [(0, 75.2), (30, 75.2), (60, 75.2), (90, 75.2), (15, 75.2), (60, 60.0004), (60, 60.0006), (-30, 10)]]
commands["chunk_starts"] = [[duration, derived.chunk_starts(duration)] for duration in [0.0004, 30, 30.0006, 59.9, 120.5]]

retimes = [retimed.Retime(1.5, 4.25), retimed.Retime(0.1234, 9.8766, True, 2.5, True), retimed.Retime(3, 7, False, 0.125), retimed.Retime(2, 62.5, True, 1.0)]
names = [[asdict(r), size.value, r.name(size)] for r in retimes for size in retimed.CopySize]
parsed = [[name, (lambda n: None if n is None else [n[0].value, asdict(n[1])])(retimed.Retime.named(name))] for name in [
    "reversed-full-1500-4250.mp4", "retimed-preview-123-9877-x2.5-pitch-reversed.mp4", "retimed-full-3000-7000-x0.125.mp4", "notes.txt", "reversed-huge-1-2.mp4", "retimed-full-1-2.mp4", "reversed-full-a-2.mp4",
]]
pieces = [[retimed.piece_secs(w, h, fps)] for w, h, fps in [(1920, 1080, 30), (3840, 2160, 60), (640, 360, 25), (1280, 720, 0.5)]]


def commands_of(retime, size, fps, piece):
    """_reverse_in_pieces's commands, run against a stub that records them."""
    seen = []
    original = retimed._run
    retimed._run = lambda command, what: seen.append(command)
    target = Path("/tmp/claude-retimed-fixture") / retime.name(size)
    try:
        retimed._reverse_in_pieces(FFMPEG, Path("/v/source.mp4"), retime, size, target, fps, piece, lambda done: None, 2, False)
    except FileNotFoundError:
        pass
    finally:
        retimed._run = original
    listing = None
    return [[a if not a.startswith("/tmp/") else ("PIECE:" + Path(a).name if Path(a).parent.name.endswith(".pieces") else "PART") for a in c[1:]] for c in seen]


retime_commands = [
    [asdict(r), size.value, fps, piece, commands_of(r, size, fps, piece)]
    for r, size, fps, piece in [
        (retimes[0], retimed.CopySize.FULL, 29.97, 1.3),
        (retimes[1], retimed.CopySize.PREVIEW, 25.0, 4.0),
        (retimes[2], retimed.CopySize.FULL, None, 10.0),
        (retimes[3], retimed.CopySize.PREVIEW, 60.0, 7.5),
    ]
]
copies_played = [[args, [[s.value, asdict(r)] for s, r in retimed.copies_played(*args)]] for args in [(1, 2), (1, 2, 1, True), (1, 2, 8, False), (1, 2, 0.1, True, True), (1, 2, 4.0)]]

OUT.write_text(json.dumps({
    "faces": {face: {"path": str(registry().file(face)), "sha256": registry().find(face).sha256, "family": registry().get(face).family} for face in sorted(faces)},
    "pictures": pictures,
    "figures": figures,
    "peaks": {"pcm": pcm.hex(), "folded": peaks.hex()},
    "commands": commands,
    "retimed": {"names": names, "parsed": parsed, "pieces": pieces, "commands": retime_commands, "copies_played": copies_played},
}, indent=1) + "\n")
print(f"wrote {OUT}")
