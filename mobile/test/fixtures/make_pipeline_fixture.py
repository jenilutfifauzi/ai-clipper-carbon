"""Writes pipeline.json beside it: the backend's caption files (caption_file), Export file names
(frame_name), the Scene Detector's command and parsing (analysis.py), and rendering.py's ranges and
Words (analysed_range, needed_analysis, transcript_words, media_segment_words, words_file), for
test/local-pipeline.test.mjs to check the phone's port (src/local/render) against.

Run from backend/: uv run python ../mobile/test/fixtures/make_pipeline_fixture.py
"""

import json
import subprocess
from dataclasses import replace
from pathlib import Path

from pydantic import TypeAdapter

import app.analysis as analysis
from app.analysis import Analyzer, analysis_file
from app.candidates import Candidate, Layout, LayoutOverride, Segment, manual_candidate
from app.caption_files import CaptionFormat, caption_file
from app.canvas import Box
from app.config import AnalysisTuning
from app.export_files import frame_name
from app.planner import Cue, CueKey
from app.rendering import analysed_range, media_segment_words, needed_analysis, transcript_words, words_file
from app.transcript import Transcript, Word
from app.video_source import SourceMetadata

OUT = Path(__file__).with_name("pipeline.json")
CUES = TypeAdapter(list[Cue])
CANDIDATE = TypeAdapter(Candidate)


def cue(start, end, plain, at, media=None):
    return Cue(start, end, [], plain, Box(0, 0, 10, 10), 40.0, CueKey(at, media))


cues = [
    cue(0.0, 1.2345, ["Halo <semua> & kalian", "  "], 1.0),
    cue(1.2345, 2.5, ["  baris  "], 2.0),
    cue(2.5, 3.0, ["baris"], 2.0),  # one key, touching: one subtitle cue
    cue(3.5, 3.9, ["   "], 4.0),  # nothing left: no cue
    cue(4.0, 3725.0006, ["Lama sekali", "dua baris"], 5.0, "m1"),
    cue(0.5, 0.9, ["out of order"], 0.7),
]
captions = {format.value: caption_file(cues, format) for format in CaptionFormat}

frames = [[at, fps, duration, frame_name("abcd1234", at, fps, duration)] for at, fps, duration in [
    (0, 30, 10), (1.5, 30, 10), (61.999, 29.97, 120), (9.99, 25, 10), (59.5, 23.976, 75.2), (125.04, 60, 200),
]]

# The Scene Detector: its command, and its parsing of a log.
calls = []
analyzer = Analyzer(Path("/bin/ffmpeg"), Path("/m/blaze.tflite"), AnalysisTuning())
log = "frame...\n[scdet @ 0x1] lavfi.scd.score: 23.1, lavfi.scd.time: 2.4\n[scdet @ 0x1] lavfi.scd.score: 15, lavfi.scd.time: 0\n" \
      "[scdet @ 0x1] lavfi.scd.score: 40.2, lavfi.scd.time: 7.30049\n[scdet] lavfi.scd.time: 2.4\n[scdet] lavfi.scd.time: 31.5\n"


def fake_run(command, stdout, stderr, read):
    calls.append(command[1:])
    stderr.write(log.encode())


analyzer._run = fake_run
scenes = analyzer.detect_scenes(Path("/job/master.mp4"), 12.3456, 30.0)

source = SourceMetadata(duration=100.0, fps=30.0, width=1920, height=1080, codec="h264")
portrait = SourceMetadata(duration=100.0, fps=30.0, width=1080, height=1920, codec="h264")
base = manual_candidate("c1", 10.0, 40.0)
segments = [
    Segment(id="s1", start=10.0, end=20.0),
    Segment(id="s2", start=20.0, end=20.0, hold=1.5),
    Segment(id="s3", start=20.0, end=30.0),
    Segment(id="s4", start=55.0, end=55.0, hold=1.0),
    Segment(id="m", start=1.0, end=4.0, media="a" * 32),
]
cut = replace(base, segments=segments, layout_overrides=[LayoutOverride(at=25.0, layout=Layout.MANUAL)])
manual = replace(base, layout=Layout.MANUAL)
ranges = []
for candidate in (cut, manual):
    for segment in candidate.main_track():
        ranges.append({
            "candidate": CANDIDATE.dump_python(candidate, mode="json"),
            "segment": segment.id,
            "range": analysed_range(candidate, segment, source.duration),
            "landscape": needed_analysis(candidate, segment, source),
            "portrait": needed_analysis(candidate, segment, portrait),
        })

words = [Word(t, round(0.5 + i * 0.7, 3), round(0.9 + i * 0.7, 3)) for i, t in enumerate("satu dua tiga empat lima enam tujuh delapan sembilan sepuluh".split())]
transcript = Transcript("id", "whisper", words, [])
media_segment = Segment(id="m", start=2.0, end=4.5, media="a" * 32)

OUT.write_text(json.dumps({
    "cues": CUES.dump_python(cues, mode="json"),
    "captions": captions,
    "frames": frames,
    "scenes": {"command": calls[0], "scenes": [[s.start, s.end] for s in scenes], "log": log, "start": 12.3456, "duration": 30.0},
    "analysis_file": [analysis_file(1.2345, 99.9995), words_file(1.2345, 99.9995)],
    "ranges": ranges,
    "words": {
        "words": [[w.text, w.start, w.end] for w in words],
        "transcript": [[w.text, w.start, w.end] for w in transcript_words(transcript, 3.0, 5.0, 100.0)],
        "edge": [[w.text, w.start, w.end] for w in transcript_words(transcript, 0.2, 1.0, 5.0)],
        "media": [[w.text, w.start, w.end] for w in media_segment_words(words, media_segment)],
    },
}, indent=1))
