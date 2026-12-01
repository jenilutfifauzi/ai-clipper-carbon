"""Writes vision.json beside it: what the backend's Face Detector (analysis.Analyzer.detect_faces) and
Matte making (matte.Mattes) compute from given frames and detections, for test/local-vision.test.mjs
to check the phone's port (src/local/vision) against: detect_faces's ffmpeg command, the timestamps it
gives MediaPipe, its progress and its faces (scaled to the Source, clamped, rounded), with MediaPipe
and ffmpeg replaced by fakes that hand over fixed detections; and a Matte's size, piece frames, frame
rate and its pieces' ffmpeg commands (_made's decoder and encoder, _still's), with ffmpeg and the model
replaced by fakes; and what a Render Plan's cut-out pictures read (rendering.matte_reads), the plan
reading its pieces (rendering.matted, with a fake runner) and the Preview Plan's list of them
(editor.preview_mattes), over plan.json's plans (make_plan_fixture.py) given Background removal.

Run from backend/: uv run python ../mobile/test/fixtures/make_vision_fixture.py
"""

import json
import random
import subprocess
import sys
import types
from fractions import Fraction
from pathlib import Path

import numpy as np

from app.analysis import Analyzer
from app.config import AnalysisTuning
from app import matte as matte_module
from app.rendering import pieces_and_copy
from app.matte import Mattes
from app.video_source import SourceMetadata
import copy
import dataclasses

from pydantic import TypeAdapter

from app.editor import preview_mattes
from app.media import MediaNotFound
from app.planner import RenderPlan
from app.rendering import matte_reads, matted, media_mattes

OUT = Path(__file__).resolve().parent / "vision.json"


# ---- MediaPipe, faked: each frame's detections given ----


class _Box:
    def __init__(self, x: int, y: int, w: int, h: int) -> None:
        self.origin_x, self.origin_y, self.width, self.height = x, y, w, h


class _Category:
    def __init__(self, score: float) -> None:
        self.score = score


class _Detection:
    def __init__(self, box: tuple[int, int, int, int], score: float | None) -> None:
        self.bounding_box = _Box(*box)
        self.categories = [] if score is None else [_Category(score)]


class _Result:
    def __init__(self, detections: list[_Detection]) -> None:
        self.detections = detections


def install_fake_mediapipe(per_frame: list[list[tuple]], timestamps: list[int]) -> None:
    class FaceDetector:
        @classmethod
        def create_from_options(cls, options):
            return cls()

        def __enter__(self):
            return self

        def __exit__(self, *exc):
            return False

        def detect_for_video(self, image, timestamp):
            timestamps.append(timestamp)
            found = per_frame[len(timestamps) - 1]
            return _Result([_Detection(tuple(face[:4]), face[4]) for face in found])

    mp = types.ModuleType("mediapipe")
    mp.Image = lambda image_format, data: data
    mp.ImageFormat = types.SimpleNamespace(SRGB="SRGB")
    base = types.ModuleType("mediapipe.tasks.python.core.base_options")
    base.BaseOptions = lambda **kwargs: kwargs
    base.BaseOptions.Delegate = types.SimpleNamespace(CPU="CPU")
    vision = types.ModuleType("mediapipe.tasks.python.vision")
    vision.FaceDetector = FaceDetector
    vision.FaceDetectorOptions = lambda **kwargs: kwargs
    vision.RunningMode = types.SimpleNamespace(VIDEO="VIDEO")
    for name in ["mediapipe.tasks", "mediapipe.tasks.python", "mediapipe.tasks.python.core"]:
        sys.modules[name] = types.ModuleType(name)
    sys.modules["mediapipe"] = mp
    sys.modules["mediapipe.tasks.python.core.base_options"] = base
    sys.modules["mediapipe.tasks.python.vision"] = vision


class _Stdout:
    def __init__(self, data: bytes) -> None:
        self.data = data

    def read(self, size: int) -> bytes:
        chunk, self.data = self.data[:size], self.data[size:]
        return chunk


def face_case(rng: random.Random, width: int, height: int, fps: float, start: float, duration: float, frames: int, tuning: AnalysisTuning) -> dict:
    metadata = SourceMetadata(duration=start + duration + 5, fps=fps, width=width, height=height, codec="h264")
    decoded_w = min(tuning.face_width, width) // 2 * 2
    decoded_h = max(2, round(height * decoded_w / width / 2) * 2)
    per_frame = []
    for _ in range(frames):
        faces = []
        for _ in range(rng.choice([0, 1, 1, 2, 3])):
            w, h = rng.randint(1, decoded_w // 2), rng.randint(1, decoded_h // 2)
            # Boxes past every edge, as BlazeFace gives for a face cut by the frame.
            x, y = rng.randint(-w // 2, decoded_w - w // 2), rng.randint(-h // 2, decoded_h - h // 2)
            score = None if rng.random() < 0.1 else float(np.float32(rng.uniform(0.5, 1.0)))
            faces.append([x, y, w, h, score])
        # One box wholly off the frame: dropped.
        if rng.random() < 0.2:
            faces.append([-50, -50, 10, 10, 0.75])
        per_frame.append(faces)
    timestamps: list[int] = []
    install_fake_mediapipe(per_frame, timestamps)
    commands = []
    analyzer = Analyzer(Path("ffmpeg"), Path("model.tflite"), tuning)

    def run(command, stdout, stderr, read):
        commands.append(command)
        read(types.SimpleNamespace(stdout=_Stdout(bytes(decoded_w * decoded_h * 3 * frames))))

    analyzer._run = run
    progress: list[float] = []
    found = analyzer.detect_faces(Path("/v/source.mp4"), metadata, start, duration, progress.append)
    return {
        "options": {
            "width": decoded_w, "height": decoded_h, "sourceWidth": width, "sourceHeight": height, "start": start, "duration": duration,
            "step": tuning.face_step, "stepSecs": tuning.face_step / fps, "confidence": tuning.face_confidence,
        },
        "detections": [[v if v is not None else 0.0 for face in faces for v in face] for faces in per_frame],
        "command": commands[0][1:],
        "timestamps": timestamps,
        "progress": progress,
        "frames": [{"at": frame.at, "faces": [[f.x, f.y, f.width, f.height, f.score] for f in frame.faces]} for frame in found],
    }


# ---- Mattes: commands captured, the model faked ----


class _FakeMatter:
    version = "rvm-mnv3-2"

    def run(self):
        return lambda frame: np.zeros(frame.shape[:2], np.uint8)


class _Popen:
    made: list[list[str]] = []

    def __init__(self, command, stdin=None, stdout=None, stderr=None):
        _Popen.made.append(command)
        self.returncode = 0
        self.stdout = _Stdout(b"")
        self.stdin = types.SimpleNamespace(write=lambda data: None, close=lambda: None)

    def kill(self):
        pass

    def wait(self):
        return 0

    def poll(self):
        return 0


def matte_case(width: int, height: int, fps: float, duration: float, piece: int, tmp: Path) -> dict:
    mattes = Mattes(tmp / "mattes", Path("/v/source.mp4"), (width, height, fps), duration)
    _Popen.made = []
    original = matte_module.subprocess.Popen
    matte_module.subprocess.Popen = _Popen
    try:
        try:
            mattes._made(Path("ffmpeg"), _FakeMatter(), piece, tmp / "target.mp4", lambda done: None, False)
        except RuntimeError:
            pass  # no frame was read: the commands are what is wanted
    finally:
        matte_module.subprocess.Popen = original
    decode, encode = _Popen.made
    return {
        "frame": [width, height, fps],
        "duration": duration,
        "piece": piece,
        "size": list(mattes.size()),
        "frames": list(mattes.frames(piece)),
        "decode": decode[1:-1],
        "encode": encode[1:-1],
    }


def still_case(width: int, height: int, tmp: Path) -> dict:
    mattes = Mattes(tmp / "m.mattes", Path("/v/picture.png"), (width, height, 0), 0.0, still=True)
    made = []
    original = matte_module.subprocess.run

    def run(command, input=None, capture_output=False):
        made.append(command)
        w, h = mattes.size()
        return subprocess.CompletedProcess(command, 0, stdout=bytes(w * h * 3), stderr=b"")

    matte_module.subprocess.run = run
    try:
        try:
            mattes._still(Path("ffmpeg"), _FakeMatter(), tmp / "target.png", lambda done: None, False)
        except RuntimeError:
            pass  # the fake encoder writes no file
    finally:
        matte_module.subprocess.run = original
    return {"frame": [width, height], "size": list(mattes.size()), "decode": made[0][1:-1], "encode": made[1][1:-1]}


# ---- A plan's Matte reads ----

VIDEO, IMAGE = "a" * 32, "b" * 32
REMOVAL = {"subject": "person", "feather": 4.0}


def plan_reads() -> list[dict]:
    cases = {case["name"]: case["plan"] for case in json.loads((OUT.parent / "plan.json").read_text())["cases"]}
    source = Mattes(Path("/j/job1/mattes"), Path("/j/job1/source.mp4"), (1920, 1080, 30.0), 120.0)
    items = {
        VIDEO: Mattes(Path("/media/a.mattes"), Path("/media/a.mp4"), (1280, 720, 25.0), 40.0),
        IMAGE: Mattes(Path("/media/b.mattes"), Path("/media/b.png"), (800, 800, 0), 0.0, still=True),
    }

    class Library:
        def mattes(self, media_id):
            if media_id in items:
                return items[media_id]
            raise MediaNotFound(media_id)

    class Runner:
        version = "rvm-mnv3-2"

        def make(self, wanted, progress=lambda done: None):
            progress(0.5)
            progress(1.0)
            return [mattes.path(subject, self.version, part) for mattes, subject, part in wanted]

    reversed_held = copy.deepcopy(cases["segments"])
    for segment in reversed_held["segments"]:
        if segment["id"] == "s7":
            segment["reverse"] = True
        if segment["id"] == "s4":
            segment["background_removal"] = REMOVAL
    overlaid = copy.deepcopy(cases["overlays music"])
    for event in overlaid["overlays"]:
        if event["id"] in ("o1", "o2"):
            event["background_removal"] = REMOVAL
    plans = {"segments": cases["segments"], "reversed and held": reversed_held, "overlays": overlaid, "video segment": cases["segments resampled"]}
    adapter = TypeAdapter(RenderPlan)
    found = []
    for name, given in plans.items():
        plan = adapter.validate_python(given)
        library = Library()
        reads = matte_reads(plan, source, media_mattes(library))
        progress: list[float] = []
        read_plan, _ = matted(plan, source, Runner(), progress.append, media_mattes(library))
        pieces, copies = preview_mattes(plan, "job1", Runner.version, source, library)

        def matte(item):
            return None if item.matte is None else dataclasses.asdict(item.matte)

        found.append({
            "name": name,
            "plan": given,
            "reads": [[kind, i, str(own.folder), [p if isinstance(p, int) else [p.start, p.end] for p in parts]] for (kind, i), (own, parts) in reads.items()],
            "matted": {
                "segments": [matte(item) for item in read_plan.segments],
                "overlays": [matte(item) for item in read_plan.overlays],
                "behind": [matte(item) for item in read_plan.behind],
            },
            "progress": progress,
            "mattes": [dataclasses.asdict(piece) for piece in pieces],
            "matte_copies": [dataclasses.asdict(each) for each in copies],
        })
    return found


def main() -> None:
    import tempfile

    rng = random.Random(5)
    tuning = AnalysisTuning()
    faces = [
        face_case(rng, 1920, 1080, 30.0, 12.5, 8.0, 80, tuning),
        face_case(rng, 1080, 1920, 29.97002997002997, 0.0, 6.4, 64, tuning),
        face_case(rng, 406, 720, 25.0, 3.333, 2.0, 17, tuning),
        face_case(rng, 3840, 2160, 59.94005994005994, 100.0, 3.0, 60, tuning),
        face_case(rng, 640, 480, 24.0, 1.0, 0.05, 1, tuning),
    ]
    rates = [30.0, 29.97002997002997, 25.0, 23.976023976023978, 59.94005994005994, 24.0, 0.5, 12.5, 1000 / 33, 30.000030000030002, 7.3]
    with tempfile.TemporaryDirectory() as folder:
        tmp = Path(folder)
        pieces = [
            matte_case(1920, 1080, 30.0, 95.3, 0, tmp),
            matte_case(1920, 1080, 30.0, 95.3, 90, tmp),
            matte_case(1080, 1920, 29.97002997002997, 61.0, 20, tmp),
            matte_case(3840, 2160, 59.94005994005994, 33.3, 30, tmp),
            matte_case(406, 720, 25.0, 12.0, 10, tmp),
            matte_case(1280, 720, 0, 14.0, 10, tmp),
        ]
        stills = [still_case(4000, 3000, tmp), still_case(500, 501, tmp), still_case(1, 1, tmp)]
    wanted_mattes = Mattes(Path("/m"), Path("/v.mp4"), (1920, 1080, 30.0), 95.3)
    copies = [
        [[start, end, reverse, hold], [p if isinstance(p, int) else [p.start, p.end] for p in pieces_and_copy(wanted_mattes, start, end, reverse, hold)]]
        for start, end, reverse, hold in [(3.2, 25.0, False, None), (3.2, 25.0, True, None), (19.99, 20.01, True, 1.5), (89.0, 95.3, False, None)]
    ]
    OUT.write_text(json.dumps({
        "faces": faces,
        "rates": [[rate, str(Fraction(rate).limit_denominator(1001))] for rate in rates],
        "pieces": pieces,
        "stills": stills,
        "pieces_and_copy": copies,
        "plans": plan_reads(),
    }, indent=1) + "\n")


if __name__ == "__main__":
    main()
