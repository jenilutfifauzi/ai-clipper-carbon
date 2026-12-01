# Mobile, fully offline: the clipper on the phone

Status: needs-triage

## Destination

The Android app works with no server and no account: no Clerk sign-in, no FastAPI, no tunnel. A
video picked from the phone becomes Candidates, is edited in the same native screens (PR #38), and is
rendered on the phone. Decided by the owner (2026-12-01): "sementara semua full offline", except the
LLM: "llm tetep pakai gemini aja". The phone calls the Gemini API itself with a key kept on the phone
(Pengaturan); the steps that need the LLM need the internet, everything else does not.

## Why it is a rewrite, not a switch

The backend (`backend/app`, ~33k lines of Python) needs, besides FastAPI and SQLite:

| Backend piece | What it uses | Offline Android alternative |
| --- | --- | --- |
| Transcription (`transcriber.py`, Silero VAD) | faster-whisper / mlx-whisper | **sherpa-onnx** (Whisper or SenseVoice ONNX + Silero VAD), via `react-native-sherpa-onnx`; or `whisper.rn` (whisper.cpp, CPU only on Android) |
| Clip scoring, Hooks, planner, posting copy, Agent (`selection.py`, `planner.py`, `agent/`) | Cloud LLM (DeepSeek / Gemini / Anthropic) | **Gemini API, called from the phone** (owner's decision), with the backend's prompts and Gemini settings (`llm.py`, `GEMINI_MODEL`). On-device llama.rn was considered and not chosen |
| Rendering (`renderer.py`, `rendering.py`, effects, grades, captions) | ffmpeg | **Media3 Transformer** (already used by Local Render: crop, scale, overlays, compositions). FFmpegKit was archived 2026-07; FFmpegKitNext ships as source only |
| Narration / voices (`kokoro.py`, `narration.py`) | sherpa-onnx Kokoro | **sherpa-onnx Kokoro** (same model family), via `react-native-sherpa-onnx` |
| Faces, people, mattes (`person_model.py`, `matte.py`, Split layouts) | mediapipe, onnxruntime, opencv | **ML Kit** face detection / subject segmentation, or MediaPipe Tasks for Android |
| Storage (`storage.py`, `database.py`) | SQLite + files on disk | **expo-sqlite** + **expo-file-system** |
| YouTube URLs (`references.py`) | yt-dlp | **youtubedl-android** (yt-dlp + Python + FFmpeg packaged for Android, as Seal and YTDLnis use; yt-dlp updatable in the app), with the owner's cookies file. Needs the internet, like Gemini |

Running the Python backend inside the APK (Chaquopy) was considered and set aside: faster-whisper
(CTranslate2), mediapipe and opencv-contrib 5 have no known Android builds, ffmpeg would still have to
be shipped as a binary, and the APK would carry Python plus every model. Checked 2026-12-01 against
Chaquopy's package repository (chaquo.com/pypi-13.1): no pydantic-core (so no FastAPI/pydantic v2), no
onnxruntime, and opencv only for Python 3.8/3.10 while the backend needs 3.12.

## Shape

The native screens keep calling `mobile/src/shared/api.ts`'s `api`. Behind it, a **local backend**
(TypeScript over expo-sqlite and files, plus native modules) answers the same calls the FastAPI does,
so the 30k ported UI lines stay as they are. `NativeEventSource` streams become local event emitters.

## Slices

1. **No sign-in, local store.** Drop Clerk from the app; `api` answers from expo-sqlite: Jobs from a
   picked video, Candidates, Revisions, settings, presets, Looks, logos, fonts, Media Library.
2. **Transcribe on the phone.** Done (2026-12-01): audio decoded to 16 kHz mono WAV by
   modules/audio-decoder (MediaCodec + windowed-sinc resampling), Silero VAD chunks and Whisper via
   whisper.rn (whisper.cpp; word times from token timestamps), the ggml model (Small, 190 MB, by
   default) downloaded once as its own step. Media Words too.
3. **Choose Candidates with Gemini.** The backend's selection and planner prompts (`prompts.py`,
   `fewshot.py`, `selection.py`) sent from the phone to the Gemini API with the key from Pengaturan.
   Done (2026-12-01): Selection ported to `mobile/src/local/stores/selection.ts` (Windows, Score
   batches, shortlist, Detail pass, snapping, overlap/diversity/duration fitting, Candidates),
   `prompts.ts` (the templates byte for byte, checked against the backend's own prompts by
   `test/fixtures/make_selection_fixture.py`) and `llm.ts` (Gemini's generateContent with the
   response schema, or an OpenAI-compatible API in JSON mode; the backend's error sorting, retries,
   request pacing and quota waits in `waiting_quota`). Score answers are kept in scores.json so a
   Retry resumes; selection.json is saved; review work is kept on a re-run. No few-shot examples
   (no Reference Set or YouTube captions on the phone; the backend without a Reference Set has none
   either), audio-signal mode off, and the Template still not applied (the Job is told). The owner's
   range edits and manual Candidates snap to Words as on the server (`selection.snap`, review's
   `_snapped_keys`/`rewindow`, checked by `test/fixtures/make_review_fixture.py`).
4. **Render on the phone.** Extend the Media3 module from Local Render to the backend's render plan:
   9:16 reframing, captions and their styles, Hook titles, logos, text layers, music and mixing,
   transitions; then grades and effects as GL shader effects.
   Done (2026-12-01), with FFmpegKit instead of Media3: the backend's render pipeline ported to TS in
   `mobile/src/local/render` (planner, styles, captions, hook, text layers, renderer's commands, ASS,
   grading and Looks, video and audio effects, transitions, scaled plans, encoding, rendering.py's
   planning, editor.py's Preview Plan, caption and export files, layer pictures, retimed copies,
   filmstrips and peaks), run by the native runner (`modules/ffmpeg-runner`) through
   `stores/renders.ts` (the render queue: clips.json, Job progress, preparations, Media Words) and
   `stores/renderContext.ts`. The same ffmpeg arguments as the server, checked byte for byte against
   the backend's own code by the fixtures in `mobile/test/fixtures/make_*_fixture.py` (plan, text,
   render, draw, pictures, pipeline, preview: a saved Candidate through the Preview Plan to the
   encode's arguments), and a real render with a local ffmpeg. Where the phone differs: faces come
   from `native/faces.ts` (slice 5); until it detects, analyses hold scdet Scenes only, framed as an
   unanalysed range's faces are; scdet's cuts are also printed to a file (the runner keeps only the
   log's last 32,000 characters);
   keyed and animated pictures are drawn still at their constants (frames.py's OpenCV frame
   processes aren't ported); Background removal fails as the server's does without the person model;
   no emoji images and no CJK fallback font; `-progress pipe:1`/`-nostats` are left out of what the
   runner is handed (progress comes from FFmpegKit's statistics); AV1 exports fail (no SVT-AV1).
5. **Faces and Layouts.** ML Kit faces for reframing and Split 2/3; subject segmentation for mattes.
6. **Narration.** sherpa-onnx Kokoro voices.
7. **Agent.** Gemini with the Agent's tools, the tools run against the local backend.

## What will be lost or weaker offline

- YouTube links and Gemini need the internet; a Job from a video on the phone transcribes offline.
- Clip choice, Hooks, posting copy and the Agent need the internet (Gemini) and a Gemini API key.
- Speed: Whisper small on a phone CPU takes several times the audio's length; long podcasts are slow.
- Size: models are downloaded after install (Whisper 75–500 MB, Kokoro ~350 MB).

## Sources

- youtubedl-android: https://github.com/yausername/youtubedl-android

- whisper.rn: https://github.com/mybigday/whisper.rn
- llama.rn: https://www.npmjs.com/package/llama.rn/
- react-native-sherpa-onnx: https://github.com/XDcobra/react-native-sherpa-onnx
- FFmpegKit retirement: https://arthenica.github.io/ffmpeg-kit/ , https://github.com/arthenica/ffmpeg-kit
- Chaquopy: https://www.github.com/chaquo/chaquopy
