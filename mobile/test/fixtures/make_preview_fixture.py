"""Writes preview.json beside it: the backend's Preview Plans (app/editor.py preview_plan, which plans by
rendering.candidate_plan) of fixture Candidates of a fake Job, with what its directory holds (a
Clip's saved Words, a saved analysis), and the ffmpeg arguments the Renderer builds for each plan's
encode at the default Export Settings (Renderer._command, paths fake): for test/local-preview.test.mjs
to check the phone's whole chain (render/editor.ts → rendering.ts → planner → renderer.ts) against.

Run from backend/: uv run python ../mobile/test/fixtures/make_preview_fixture.py
"""

import json
import tempfile
from dataclasses import replace
from pathlib import Path
from types import SimpleNamespace

from pydantic import TypeAdapter

import app.editor as editor
import app.renderer as renderer_module
from app.analysis import ClipAnalysis, analysis_file
from app.candidates import Candidate, manual_candidate
from app.config import BLAZE_FACE_MODEL, AnalysisTuning, CameraTuning, RenderTuning
from app.editor import PreviewPlan, preview_plan
from app.encoding import ExportSettings
from app.media import MediaKind
from app.planner import Scene
from app.renderer import Renderer
from app.rendering import ClipWords, words_file
from app.styles import PresetStore
from app.transcript import Transcript, Word
from app.video_source import SourceMetadata

OUT = Path(__file__).with_name("preview.json")
CANDIDATE = TypeAdapter(Candidate)
PREVIEW = TypeAdapter(PreviewPlan)
MODEL = "ggml-small-q5_1"
SONG, CLIP, STILL = "a" * 32, "b" * 32, "c" * 32
ITEMS = {
    SONG: SimpleNamespace(id=SONG, name="song.m4a", kind=MediaKind.AUDIO, width=None, height=None, duration=180.0, has_audio=True, language=None),
    CLIP: SimpleNamespace(id=CLIP, name="clip.mp4", kind=MediaKind.VIDEO, width=1280, height=720, duration=20.0, has_audio=True, language=None),
    STILL: SimpleNamespace(id=STILL, name="still.png", kind=MediaKind.IMAGE, width=800, height=600, duration=None, has_audio=False, language=None),
}
LIBRARY = SimpleNamespace(find=ITEMS.get)
FILES = {SONG: "/media/song.m4a", CLIP: "/media/clip.mp4", STILL: "/media/still.png"}

# No picture is made here (the test has no text layers' pictures to compare): the names are enough.
editor.make_pictures = lambda *args, **kwargs: {}

texts = ("jadi gue pernah rugi lima ratus juta serius iya beneran waktu itu umur dua puluh terus gue bangkit lagi pelan "
         "pelan dan akhirnya bisa balik modal dalam dua tahun").split()
words = [Word(text, round(1.0 + i * 0.52, 3), round(1.0 + i * 0.52 + 0.4, 3)) for i, text in enumerate(texts)]
transcript = Transcript("id", "whisper", words, [])
source = SourceMetadata(duration=60.0, fps=30.0, width=1920, height=1080, codec="h264")
portrait = SourceMetadata(duration=60.0, fps=25.0, width=1080, height=1920, codec="h264")

base = manual_candidate("c1", 2.0, 14.0)
candidates = {
    "plain": base,
    "hooked": replace(base, id="c2", hook_text="Rugi 500 juta di umur 20", title="Rugi"),
    "edited": CANDIDATE.validate_python({
        **CANDIDATE.dump_python(base, mode="json"), "id": "c3", "hook_text": "Bangkit lagi",
        "word_edits": [{"at": round((words[3].start + words[3].end) / 2, 3), "text": "RUGI", "emphasis": True}],
        "source_volume": 0.8,
    }),
    "cut": CANDIDATE.validate_python({
        **CANDIDATE.dump_python(base, mode="json"), "id": "c4",
        "segments": [
            {"id": "s1", "start": 2.0, "end": 6.0},
            {"id": "s2", "start": 8.0, "end": 12.5, "speed": 1.5, "fade_in": 0.3},
            {"id": "s3", "start": 12.5, "end": 12.5, "hold": 1.0},
        ],
        "transitions": [{"after": "s1", "kind": "fade", "secs": 0.5}],
    }),
    "manual": CANDIDATE.validate_python({**CANDIDATE.dump_python(base, mode="json"), "id": "c5", "layout": "manual", "aspect": "1:1"}),
    "captions off": replace(base, id="c6"),
    "music and overlays": CANDIDATE.validate_python({
        **CANDIDATE.dump_python(base, mode="json"), "id": "c7", "hook_text": "Dengar ini",
        "music": [
            {"id": "m1", "media": SONG, "start": 0.5, "secs": 8, "offset": 3.0, "volume": 0.5, "fade_in": 1, "fade_out": 2, "duck": -12},
            {"id": "m2", "start": 9.0, "secs": 2, "offset": 30.0},
        ],
        "overlays": [
            {"id": "o1", "media": STILL, "start": 1.0, "secs": 4.0, "transform": {"x": 0.5, "y": 0.3, "scale": 0.4}},
            {"id": "o2", "media": CLIP, "start": 6.0, "secs": 3.0, "offset": 2.0, "volume": 0.7},
        ],
        "grade": {"adjust": {"exposure": 0.3, "contrast": 12, "saturation": 10}},
    }),
}

cases = []
with tempfile.TemporaryDirectory() as folder:
    job_dir = Path(folder)
    presets = PresetStore(job_dir / "presets.json")
    settings = SimpleNamespace(whisper_model=MODEL, analysis=AnalysisTuning(), camera=CameraTuning(), ffmpeg_bin=Path("/bin/ffmpeg"))
    # The cut Candidate's first Segment has its own Words saved; the plain one an analysis.
    own = [Word(w.text.upper(), round(w.start - 2.0 + 0.01, 3), round(w.end - 2.0 + 0.01, 3)) for w in words if 0.5 < w.start < 7]
    saved_words = ClipWords(2.0, 6.0, "id", MODEL, own)
    (job_dir / "words").mkdir()
    (job_dir / words_file(2.0, 6.0)).write_bytes(TypeAdapter(ClipWords).dump_json(saved_words))
    analysis = ClipAnalysis(2.0, 14.0, AnalysisTuning(), BLAZE_FACE_MODEL.name, [Scene(0.0, 5.5), Scene(5.5, 12.0)], [], faces=False)
    files = {words_file(2.0, 6.0): json.loads(TypeAdapter(ClipWords).dump_json(saved_words))}
    for name, candidate in candidates.items():
        captions = name != "captions off"
        meta = portrait if name == "manual" else source
        job = SimpleNamespace(
            id="job1", source=SimpleNamespace(metadata=meta, video="master.mp4"),
            options=SimpleNamespace(language="id", captions=captions), preparing=[], transcribing=[],
        )
        preview = preview_plan(job, job_dir, transcript, candidate, settings, presets, media=LIBRARY)
        captured = []

        def run(command, **kwargs):
            captured.append([str(part) for part in command[1:]])
            return SimpleNamespace(returncode=0, stderr="", stdout="")

        renderer = Renderer(Path("/bin/ffmpeg"), RenderTuning())
        export = ExportSettings()
        clips = job_dir / "clips"
        clips.mkdir(exist_ok=True)
        with renderer._drawing(job_dir / "master.mp4", preview.plan, clips / "out.mp4", None, {}, {}, export) as drawing:
            command = renderer._command(
                job_dir / "master.mp4", drawing.plan, None, "libx264", clips / ".out.part.mp4", clips / ".out.part.jpg",
                drawing.subtitles, drawing.logo, {k: Path(v) for k, v in FILES.items()}, {}, drawing.fonts, {}, drawing.above, export, mattes=drawing.mattes,
            )
            script = drawing.subtitles.read_text() if drawing.subtitles else None
        cases.append({
            "name": name,
            "candidate": CANDIDATE.dump_python(candidate, mode="json"),
            "metadata": meta.__dict__ if hasattr(meta, "__dict__") else None,
            "captions": captions,
            "preview": PREVIEW.dump_python(preview, mode="json"),
            "command": [str(part).replace(str(job_dir), "/job") for part in command[1:]],
            "script": script,
        })

OUT.write_text(json.dumps({"items": {k: {**v.__dict__, "kind": str(v.kind)} for k, v in ITEMS.items()}, "media_files": FILES, "transcript": TypeAdapter(Transcript).dump_python(transcript, mode="json"), "files": files, "model": MODEL, "cases": cases}, indent=1))
print(len(cases), "cases")
