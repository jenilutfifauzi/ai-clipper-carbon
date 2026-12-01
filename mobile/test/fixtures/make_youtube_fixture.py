"""Writes youtube.json beside it: what the backend's YouTube Video Source does (app/video_source.py's
YtDlpVideoSource options, DownloadProgress, _caption_track; app/transcript.py's parse_json3; the
ffmpeg commands yt-dlp's merger, remuxer and HLS fixup run), for test/local-youtube.test.mjs to check
the phone's port (src/local/stores/youtube.ts) against.

The phone runs yt-dlp from its command line, so the phone's arguments (asked of youtube.ts through
node) are parsed here by yt-dlp's own parse_options and recorded beside the options the backend
passes; the lines the phone has yt-dlp print are made by yt-dlp's own evaluate_outtmpl.

Run from backend/: uv run python ../mobile/test/fixtures/make_youtube_fixture.py
"""

import json
import subprocess
import tempfile
from pathlib import Path
from types import SimpleNamespace

import yt_dlp
from yt_dlp import YoutubeDL
from yt_dlp.postprocessor import ffmpeg as ffmpeg_pp

import app.video_source as video_source
from app.transcript import parse_json3
from app.video_source import DownloadProgress, YtDlpVideoSource, _caption_track
from app.pipeline import DOWNLOAD_HINT

OUT = Path(__file__).with_name("youtube.json")
MOBILE = Path(__file__).resolve().parents[2]

# ---- Options: the backend's, and the phone's arguments as yt-dlp parses them ----

# The options the backend hands yt-dlp, as YoutubeDL(options) is called in fetch.
captured: list[dict] = []


class FakeYoutubeDL:
    def __init__(self, options):
        captured.append(options)
        self.options = options

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def add_post_processor(self, pp, when):
        pass

    def download(self, urls):
        Path(self.options["outtmpl"].replace("%(ext)s", "mp4")).write_bytes(b"")


video_source.YoutubeDL = FakeYoutubeDL
video_source.probe = lambda ffprobe, video: None

CASES = [
    {"dest": "/data/jobs/abc", "language": "id", "cookies": None},
    {"dest": "/data/jobs/with space", "language": "pt-BR", "cookies": "/data/youtube/cookies.txt"},
    {"dest": "/data/jobs/x", "language": "en", "cookies": "/data/youtube/cookies.txt"},
]
# The keys of the backend's options the phone passes as they are.
SHARED = [
    "format", "format_sort", "merge_output_format", "writeautomaticsub", "subtitlesformat", "subtitleslangs",
    "noplaylist", "cookiefile",
]
# What the phone sets for its own reading of yt-dlp's output.
PHONE = ["ignoreerrors", "quiet", "noprogress", "simulate", "progress_delta", "progress_template", "forceprint"]


def phone_args(case: dict) -> list[str]:
    script = (
        "import { ytDlpArgs } from './src/local/stores/youtube.ts';"
        f"console.log(JSON.stringify(ytDlpArgs({json.dumps(case)})));"
    )
    out = subprocess.run(
        ["node", "--experimental-strip-types", "--no-warnings", "--input-type=module", "-e", script],
        cwd=MOBILE, check=True, capture_output=True, text=True,
    ).stdout
    return json.loads(out)


def jsonable(value):
    if isinstance(value, dict):
        return {str(k): jsonable(v) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [jsonable(v) for v in value]
    return value


options_cases = []
with tempfile.TemporaryDirectory() as tmp:
    for case in CASES:
        cookies = Path(tmp) / "cookies.txt"
        if case["cookies"]:
            cookies.write_text("# Netscape HTTP Cookie File\n")
        elif cookies.exists():
            cookies.unlink()
        source = YtDlpVideoSource.__new__(YtDlpVideoSource)
        source.settings = SimpleNamespace(
            ytdlp_cookies_file=cookies, ytdlp_cookies_from_browser=None, ffmpeg_bin=Path("/bin/ffmpeg"),
            ffprobe_bin=Path("/bin/ffprobe"),
        )
        dest = Path(tmp) / "job"
        dest.mkdir(exist_ok=True)
        captured.clear()
        source.fetch("https://youtu.be/dQw4w9WgXcQ", case["language"], dest)
        backend = captured[0]
        backend_shared = {key: backend.get(key) for key in SHARED}
        if backend_shared["cookiefile"]:
            backend_shared["cookiefile"] = case["cookies"]
        args = phone_args(case)
        parsed = yt_dlp.parse_options([*args, "https://youtu.be/dQw4w9WgXcQ"]).ydl_opts
        options_cases.append({
            "case": case,
            "args": args,
            "backend": jsonable(backend_shared),
            "backend_outtmpl": backend["outtmpl"].replace(str(dest), case["dest"]),
            "backend_postprocessors": jsonable(backend["postprocessors"]),
            "phone": jsonable({key: parsed.get(key) for key in SHARED}),
            "phone_outtmpl": parsed["outtmpl"]["default"],
            "phone_own": jsonable({key: parsed.get(key) for key in PHONE}),
            "urls": parsed.get("urls"),
        })

# ---- The lines the phone reads, as yt-dlp prints them ----

parsed = yt_dlp.parse_options([*options_cases[0]["args"], "u"]).ydl_opts
ydl = YoutubeDL({"quiet": True})
fmt = lambda **f: {"format_id": "0", "ext": "mp4", "protocol": "https", "acodec": "none", "vcodec": "none", "url": "https://x", **f}
infos = {
    "merge": {
        "id": "v", "format_id": "137+140", "ext": "mp4", "protocol": "https+https", "acodec": "mp4a.40.2", "vcodec": "avc1.640028",
        "requested_formats": [
            fmt(format_id="137", vcodec="avc1.640028", filesize=80_000_000),
            fmt(format_id="140", ext="m4a", acodec="mp4a.40.2", filesize_approx=9_000_000.5),
        ],
    },
    "single": {"id": "v", "format_id": "18", "ext": "mp4", "protocol": "https", "acodec": "mp4a.40.2", "vcodec": "avc1", "filesize": 5000},
    "single_webm_no_size": {"id": "v", "format_id": "43", "ext": "webm", "protocol": "m3u8_native", "acodec": "opus", "vcodec": "vp9"},
}
printed = {
    name: [ydl.evaluate_outtmpl(template, info) for template in parsed["forceprint"]["before_dl"]]
    for name, info in infos.items()
}
progress_template = parsed["progress_template"]["download"]
statuses = [
    {"status": "downloading", "downloaded_bytes": 100, "total_bytes": 400, "filename": "/j/source.id-orig.json3", "eta": 3},
    {"status": "downloading", "downloaded_bytes": 0, "total_bytes": 80_000_000, "filename": "/j/source.f137.mp4", "eta": None},
    {"status": "downloading", "downloaded_bytes": 40_000_000, "total_bytes": 80_000_000, "filename": "/j/source.f137.mp4", "eta": 20, "speed": 1e6},
    {"status": "finished", "downloaded_bytes": 80_000_000, "total_bytes": 80_000_000, "filename": "/j/source.f137.mp4"},
    {"status": "downloading", "downloaded_bytes": 1_000_000, "total_bytes_estimate": 9_500_000.7, "filename": "/j/source.f140.m4a", "eta": 1},
    {"status": "error", "filename": "/j/source.f140.m4a"},
    {"status": "finished", "total_bytes": 9_600_000, "filename": "/j/source.f140.m4a"},
]
progress_lines = [ydl.evaluate_outtmpl(progress_template, {"progress": s, "info": infos["merge"]}) for s in statuses]

# DownloadProgress: the reports for each plan over the statuses (none before the plan).
progress_runs = []
for name, info in [("merge", infos["merge"]), ("single", infos["single"]), ("unknown_sizes", infos["single_webm_no_size"])]:
    reports = []
    tracker = DownloadProgress(reports.append)
    before = []
    tracker.hook(statuses[0])  # the caption track, before the download starts
    before.extend(reports)
    tracker.run(info)
    for status in statuses[1:]:
        tracker.hook(status)
    progress_runs.append({"name": name, "before": before, "reports": reports})

# ---- The ffmpeg commands yt-dlp's post-processors run ----

commands = {}
with tempfile.TemporaryDirectory() as tmp:
    ydl = YoutubeDL({"quiet": True})
    runs = []

    def capture(cmd, **kwargs):
        runs.append(cmd)
        out = next(arg for arg in reversed(cmd) if arg.startswith("file:"))[len("file:"):]
        Path(out).write_bytes(b"")
        return "", "", 0

    def run_pp(pp, info, codec=None, metadata=None):
        runs.clear()
        assert pp.available, "a local ffmpeg is needed to make the fixture"
        pp.get_audio_codec = lambda path: codec
        pp.get_metadata_object = lambda path: metadata or {"format": {"format_name": "mp4"}}
        real = ffmpeg_pp.Popen.run
        ffmpeg_pp.Popen.run = capture
        try:
            pp.run(info)
        finally:
            ffmpeg_pp.Popen.run = real
        assert len(runs) == 1, runs
        return [str(arg) for arg in runs[0][1:]]

    d = Path(tmp)
    for name in ("source.f137.mp4", "source.f140.m4a", "source.f96.mp4", "source.f234.mp4", "source.webm", "source.mp4"):
        (d / name).write_bytes(b"x")
    merges = {
        "video_audio": [
            {"format_id": "137", "ext": "mp4", "protocol": "https", "acodec": "none", "vcodec": "avc1"},
            {"format_id": "140", "ext": "m4a", "protocol": "https", "acodec": "mp4a.40.2", "vcodec": "none"},
        ],
        "muxed_hls_and_audio": [
            {"format_id": "96", "ext": "mp4", "protocol": "m3u8_native", "acodec": "mp4a.40.2", "vcodec": "avc1"},
            {"format_id": "234", "ext": "mp4", "protocol": "m3u8_native", "acodec": "mp4a.40.2", "vcodec": "none"},
        ],
    }
    for name, formats in merges.items():
        files = [str(d / f"source.f{f['format_id']}.{f['ext']}") for f in formats]
        info = {
            "filepath": str(d / "source.mp4"),
            "requested_formats": [{**f, "filepath": path} for f, path in zip(formats, files)],
            "__files_to_merge": files,
        }
        commands[f"merge_{name}"] = {"formats": formats, "args": run_pp(ffmpeg_pp.FFmpegMergerPP(ydl), info, codec="aac")}
    commands["remux_webm"] = {
        "args": run_pp(ffmpeg_pp.FFmpegVideoRemuxerPP(ydl, "mp4"), {"filepath": str(d / "source.webm"), "ext": "webm"}),
    }
    for codec in ("aac", "opus"):
        info = {"filepath": str(d / "source.mp4"), "ext": "mp4", "protocol": "m3u8_native"}
        commands[f"fixup_m3u8_{codec}"] = {
            "args": run_pp(ffmpeg_pp.FFmpegFixupM3u8PP(ydl), info, codec=codec, metadata={"format": {"format_name": "mpegts"}}),
        }
    commands = json.loads(json.dumps(commands).replace(str(d), "/j"))

# ---- Captions ----

with tempfile.TemporaryDirectory() as tmp:
    d = Path(tmp)
    tracks = {}
    for files in ([], ["source.id.json3"], ["source.id-orig.json3", "source.id.json3"], ["source.en.json3"]):
        for name in d.iterdir():
            name.unlink()
        for name in files:
            (d / name).write_text("{}")
        tracks[",".join(files)] = _caption_track(d, "id")

json3 = {
    "events": [
        {"tStartMs": 0, "dDurationMs": 4000, "segs": [{"utf8": "Halo"}, {"utf8": " semua", "tOffsetMs": 600}]},
        {"tStartMs": 1000, "segs": [{"utf8": "\n"}]},
        {"tStartMs": 4200, "segs": [{"utf8": "\x1cini"}, {"utf8": "  ", "tOffsetMs": 100}, {"utf8": "lanjut ", "tOffsetMs": 900}]},
        {"tStartMs": 6000, "dDurationMs": 500, "segs": [{"utf8": "akhir"}]},
        {"tStartMs": 9000, "dDurationMs": 1, "segs": []},
        {"tStartMs": 9500},
    ]
}
data = json.dumps(json3)
transcript = parse_json3(data, "id")

OUT.write_text(json.dumps({
    "options": options_cases,
    "printed": printed,
    "progress_lines": progress_lines,
    "statuses": statuses,
    "progress_runs": progress_runs,
    "commands": commands,
    "tracks": tracks,
    "json3": data,
    "transcript": {
        "language": transcript.language, "source": transcript.source,
        "words": [w.__dict__ for w in transcript.words], "segments": [s.__dict__ for s in transcript.segments],
    },
    "download_hint": DOWNLOAD_HINT,
    "yt_dlp_version": yt_dlp.version.__version__,
}, indent=1, ensure_ascii=False) + "\n")
print(f"wrote {OUT}")
