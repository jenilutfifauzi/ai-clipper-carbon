"""Writes render.json beside it: Render Plans made by the backend's own planner (plan_render) and the
exact ffmpeg arguments its Renderer builds for them (the encode's `_command`, a still's, `render_audio`,
`save_sound`, `_measure`, `_loudness_of`), for test/local-render.test.mjs to check the phone's port
(src/local/render/renderer.ts) against, argument for argument. Paths are fake (/job/…), the same in
both; the ffmpeg binary is left out, as the phone's runner takes the arguments alone.

Run from backend/: uv run python ../mobile/test/fixtures/make_render_fixture.py
"""

import json
import os
from dataclasses import replace
from pathlib import Path

from pydantic import TypeAdapter

import app.renderer as renderer_module
from app.audio_effects import AudioEffect, checked_effects
from app.candidates import Ease, Grade, Keyframe, MusicClip, Overlay, Shape, TextLayer
from app.canvas import canvas_for
from app.config import RenderTuning
from app.encoding import ExportSettings, output_size
from app.planner import Join, MediaInfo, RenderPlan, Scene, SegmentInput, plan_render
from app.renderer import Renderer, picture_layouts
from app.scaled_plan import scaled_plan
from app.styles import CaptionStyle, HookStyle, WatermarkKind, WatermarkStyle
from app.transcript import Word
from app.transition_kinds import TransitionKind, TransitionSound

OUT = Path(__file__).with_name("render.json")
SONG, CLIP, STILL = "a" * 32, "b" * 32, "c" * 32
PLAN = TypeAdapter(RenderPlan)
SOURCE = Path("/job/source.mp4")
FILES = {SONG: Path("/media/song.m4a"), CLIP: Path("/media/clip.mp4"), STILL: Path("/media/still.png"), "retimed": Path("/job/retimed/r1.mp4")}
INFO = {
    SONG: MediaInfo(0, 0, 200.0, True),
    CLIP: MediaInfo(1280, 720, 30.0, True),
    STILL: MediaInfo(800, 600, None, False),
}
LOUDNORM = {
    "input_i": "-23.41", "input_tp": "-4.20", "input_lra": "6.30", "input_thresh": "-33.80",
    "output_i": "-14.01", "output_tp": "-1.50", "output_lra": "5.10", "output_thresh": "-24.40",
    "normalization_type": "linear", "target_offset": "0.01",
}
ITEM_LUFS = -27.25


class Captured:
    def __init__(self) -> None:
        self.commands: list[list[str]] = []

    def run(self, command, **kwargs):
        self.commands.append([str(part) for part in command[1:]])
        output = "[Parsed_loudnorm_0 @ 0x1] \n" + json.dumps({**LOUDNORM, "input_i": str(ITEM_LUFS) if "print_format=json[measured]" in " ".join(command) and "loudnorm=I=" not in " ".join(command) else LOUDNORM["input_i"]}, indent=4)
        return type("Result", (), {"returncode": 0, "stderr": output, "stdout": ""})()


captured = Captured()
renderer_module.subprocess.run = captured.run  # type: ignore[assignment]
renderer_module.os.replace = lambda a, b: None  # type: ignore[assignment]

SOURCE_META = type("Meta", (), {})
from app.video_source import SourceMetadata  # noqa: E402

META = SourceMetadata(duration=600.0, fps=29.97, width=1920, height=1080, codec="h264")
words = [Word(text, round(0.4 + i * 0.45, 3), round(0.4 + i * 0.45 + 0.35, 3)) for i, text in enumerate("ini contoh kata kata yang diucapkan di klip ini ya".split())]

effects = checked_effects([AudioEffect("denoise"), AudioEffect("sweet", {"amount": 40}), AudioEffect("echo"), AudioEffect("hall", enabled=False)], "s")
normalize = checked_effects([AudioEffect("enhance-voice"), AudioEffect("normalize", {"target": -20})], "s")
ease = Ease(0.42, 0.0, 0.58, 1.0)
KEYS = {"volume": [Keyframe(0.0, 1.0), Keyframe(1.5, 0.4, ease), Keyframe(3.0, 1.2)]}

music = TypeAdapter(list[MusicClip]).validate_python([
    {"id": "m1", "media": SONG, "start": 0.5, "secs": 6, "offset": 12.0, "volume": 0.6, "fade_in": 1, "fade_out": 1.5, "duck": -12},
    {"id": "m2", "media": SONG, "start": 4.0, "secs": 3, "offset": 30.25, "keys": {"volume": [{"at": 0, "value": 0.2}, {"at": 2, "value": 0.9, "ease": [0.42, 0, 0.58, 1]}]}, "speed": 1.25},
    {"id": "m3", "start": 2.0, "secs": 2.5, "offset": 100.0, "volume": 0.5},
    {"id": "m4", "media": SONG, "start": 1.0, "secs": 2, "muted": True},
    {"id": "m5", "media": SONG, "start": 3.0, "secs": 2, "speed": 0.8, "pitch": True, "audio_effects": [{"id": "bass", "params": {"gain": 6}}]},
])
overlays = TypeAdapter(list[Overlay]).validate_python([
    {"id": "o1", "media": CLIP, "start": 1.0, "secs": 3.0, "offset": 2.0, "volume": 0.5},
    {"id": "o2", "media": STILL, "start": 2.0, "secs": 2.0},
])


def segments(kind: TransitionKind, sound: TransitionSound, **knobs) -> list[SegmentInput]:
    return [
        SegmentInput(10.0, 14.0, scenes=[Scene(0.0, 4.0)], id="s1", fade_in=0.3, keys=KEYS, words=words),
        SegmentInput(20.0, 26.0, id="s2", speed=1.5, pitch=False, join=Join(kind, 0.5, sound, **knobs), audio_effects=effects, volume=0.8),
        SegmentInput(0.0, 6.0, media=CLIP, width=1280, height=720, id="s3", speed=2.0, pitch=True, join=Join(TransitionKind.FADE, 0.4)),
        SegmentInput(40.0, 40.0, id="s4", hold=1.2),
        SegmentInput(50.0, 55.0, id="s5", muted=True, fade_out=0.5, grade=Grade()),
    ]


cases: list[tuple[str, dict, dict]] = []


def case(name: str, plan: RenderPlan, export: ExportSettings = ExportSettings(), logo: Path | None = None, files=FILES, encoder="libx264", still_at=None) -> None:
    cases.append((name, {"plan": plan, "export": export, "logo": logo, "files": files, "encoder": encoder, "still_at": still_at}, {}))


canvas = canvas_for("9:16")
case("one range", plan_render(100.0, 112.5, META, scenes=[Scene(0.0, 5.0), Scene(5.0, 12.5)], words=words, canvas=canvas))
case("one range, loudness off, 60 fps, hevc", plan_render(100.0, 112.5, META, words=words, canvas=canvas, source_volume=0.7, fps=60),
     TypeAdapter(ExportSettings).validate_python({"codec": "hevc", "fps": 60, "loudness": None, "resolution": 720}), encoder="libx265")
case("music and overlays", plan_render(
    100.0, 110.0, META, words=words, music=music, overlays=overlays, media_info=INFO, canvas=canvas, source_volume=1.3,
    music_words={"m3": [Word("di", 0.2, 0.5)]},
))
case("logo watermark", plan_render(
    100.0, 110.0, META, canvas=canvas, watermark_style=WatermarkStyle(kind=WatermarkKind.LOGO, logo="d" * 32, opacity=0.6), logo_size=(400, 200),
    grade=TypeAdapter(Grade).validate_python({"adjust": {"exposure": 0.5, "saturation": 40}}),
), logo=Path("/logos/logo1.png"))
for i, kind in enumerate(TransitionKind):
    sound = list(TransitionSound)[i % 3]
    knobs = {"colour": "#FF8800"} if kind is TransitionKind.DIPCOLOUR else {"strength": 0.8} if i % 4 == 0 else {}
    track = segments(kind, sound, **knobs)
    if i == 1:
        track = [replace(track[0], audio_effects=normalize), *track[1:]]
    plan = plan_render(10.0, 55.0, META, main_track=track, media_info=INFO, canvas=canvas, music=music[:1], fps=30 if i % 5 == 0 else None)
    # The Source Segment at 1.5x read from a fake Retimed copy every other kind, as `read_from_copies` sets.
    if i % 2:
        plan = replace(plan, segments=[replace(s, read_from="retimed") if s.id == "s2" else s for s in plan.segments])
    case(f"segments {kind.value}", plan, TypeAdapter(ExportSettings).validate_python({"resolution": [1080, 720, 1440][i % 3], "quality": ["recommended", "high", "smallest"][i % 3]}))
case("square, cbr", plan_render(100.0, 106.0, META, canvas=canvas_for("1:1"), words=words), TypeAdapter(ExportSettings).validate_python({"bitrate": {"mode": "cbr", "kbps": 6000}}))
layers = TypeAdapter(list[TextLayer]).validate_python([
    {"id": "t1", "text": "Teks di atas klip", "start": 0.5, "secs": 4},
    {"id": "t2", "text": "Kedua", "start": 2.0, "secs": 3, "transform": {"x": 300, "y": 400, "scale": 1.5, "rotation": 10}},
])
shapes = TypeAdapter(list[Shape]).validate_python([{"id": "h1", "start": 0, "secs": 5}])
# As a Candidate's are, read back from candidates.json: a Text Style's lengths validated as floats.
layers = TypeAdapter(list[TextLayer]).validate_json(TypeAdapter(list[TextLayer]).dump_json(layers))
shapes = TypeAdapter(list[Shape]).validate_json(TypeAdapter(list[Shape]).dump_json(shapes))
for resolution in (720, 1440):
    case(f"picture layers at {resolution}", plan_render(
        100.0, 106.0, META, canvas=canvas, words=words, hook="Hook di atas layer", text_layers=layers, shapes=shapes,
    ), TypeAdapter(ExportSettings).validate_python({"resolution": resolution}))
case("still", plan_render(100.0, 112.5, META, scenes=[Scene(0.0, 5.0), Scene(5.0, 12.5)], canvas=canvas), still_at=6.2)

tuning = RenderTuning()
out = []
for name, given, _ in cases:
    plan, export, logo, files = given["plan"], given["export"], given["logo"], given["files"]
    files_str = {key: str(value) for key, value in files.items()}
    renderer = Renderer(Path("/usr/bin/ffmpeg"), tuning)
    captured.commands = []
    drawn = scaled_plan(plan, output_size(export, (plan.width, plan.height)))
    subtitles = Path("/job/clips/.c1.part.ass") if (plan.captions or plan.hook) else None
    fonts = Path("/job/clips/.c1.part.fonts")
    levelled = renderer._levelled(SOURCE, plan, files, None)
    still_at = given["still_at"]
    record: dict = {"name": name, "plan": PLAN.dump_python(plan, mode="json"),
                    "gains": [[effect.params.get("gain") for effect in item.audio_effects] for item in [*levelled.segments, *levelled.audio]],
                    "export": TypeAdapter(ExportSettings).dump_python(export, mode="json"), "logo": None if logo is None else str(logo),
                    "files": files_str, "encoder": given["encoder"], "still_at": still_at, "subtitles": None if subtitles is None else str(subtitles)}
    pictures = {layout.name: Path(f"/job/pictures/{layout.name}") for layout in picture_layouts(plan, export)}
    above = Path("/job/clips/.c1.part-above.ass") if plan.picture_layers else None
    record["pictures"] = {name: str(path) for name, path in pictures.items()}
    record["scales"] = [[layout.scale, *layout.raster] for layout in picture_layouts(plan, export)]
    record["above"] = None if above is None else str(above)
    if still_at is None:
        loudness = None if export.loudness is None else LOUDNORM
        record["command"] = [str(part) for part in renderer._command(
            SOURCE, scaled_plan(levelled, output_size(export, (plan.width, plan.height))), loudness, given["encoder"],
            Path("/job/clips/.c1.part.mp4"), Path("/job/clips/.c1.part.jpg"), subtitles, logo, files, {}, fonts, pictures, above, export,
        )[1:]]
    else:
        record["command"] = [str(part) for part in renderer._command(
            SOURCE, scaled_plan(levelled, output_size(export, (plan.width, plan.height))), None, "png",
            Path("/job/exports/.f.part.png"), Path("/job/exports/.f.part.png"), subtitles, logo, files, {}, fonts, pictures, above, export,
            still_at=still_at,
        )[1:]]
    captured.commands = []
    record["measured"] = renderer._measure(SOURCE, levelled, -14, files)
    record["measure"] = captured.commands[-1]
    captured.commands = []
    renderer.render_audio(SOURCE, plan, Path("/job/exports/c1.wav"), "wav", -16, files)
    record["audio_wav"] = captured.commands
    captured.commands = []
    renderer.render_audio(SOURCE, plan, Path("/job/exports/c1.m4a"), "m4a", None, files)
    record["audio_m4a"] = captured.commands
    sounds = []
    for segment in plan.segments[:3]:
        alone = replace(plan, segments=[replace(segment, start=0.0, end=round(segment.end - segment.start, 3))], audio=[], transitions=[])
        captured.commands = []
        renderer.save_sound(SOURCE, alone, Path("/job/sound.wav"), files)
        sounds.append(captured.commands)
    for event in plan.audio[:2]:
        alone = replace(plan, segments=[], audio=[replace(event, start=0.0, end=round(event.end - event.start, 3))], transitions=[])
        captured.commands = []
        renderer.save_sound(SOURCE, alone, Path("/job/sound.wav"), files)
        sounds.append(captured.commands)
    record["sounds"] = sounds
    out.append(record)

OUT.write_text(json.dumps({"loudnorm": LOUDNORM, "item_lufs": ITEM_LUFS, "cases": out}, separators=(",", ":"), ensure_ascii=False) + "\n")
print(f"{len(out)} cases")
