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
| Narration / voices (`kokoro.py`, `narration.py`) | sherpa-onnx Kokoro | **sherpa-onnx Kokoro** (the same model), in the app's own module (`modules/kokoro-tts`, slice 6) |
| Faces, people, mattes (`person_model.py`, `matte.py`, Split layouts) | mediapipe, onnxruntime, opencv | **ML Kit** face detection / subject segmentation, or MediaPipe Tasks for Android |
| Storage (`storage.py`, `database.py`) | SQLite + files on disk | **expo-sqlite** + **expo-file-system** |
| YouTube URLs (`video_source.py`, `references.py`) | yt-dlp | **youtubedl-android** (yt-dlp + Python packaged for Android, as Seal and YTDLnis use; yt-dlp updatable in the app), with the owner's cookies file; its formats merged by FFmpegKit. Needs the internet, like Gemini. Done (slice 8) |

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
   either), audio-signal mode off, and the Job's Template applied to its new Candidates as the server does (jobsPipeline.ts: `newCandidatesTemplate` resolves the default Template and tells the Job when a chosen one is gone; `branded` then fits it to the Candidates). The owner's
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
   Done (2026-12-01), with MediaPipe and onnxruntime instead of ML Kit, so that the phone finds what
   the server finds: `modules/vision` (Kotlin) runs MediaPipe Tasks' FaceDetector 1.1.0 (the
   backend's mediapipe release) with the backend's own `blaze_face_full_range.tflite` (shipped in the
   module's assets, 1.1 MB, the same SHA-256 as scripts/download_assets.py's; the Tasks graph
   configures full-range anchors for its 192 px input, Python and Android alike) in VIDEO mode on the
   CPU, on detect_faces's frames: ffmpeg (FFmpegKit) decodes `framestep,scale` rgb24 into a named pipe
   the module reads, as the server's stdout (`vision/native.ts`); boxes scaled, clamped and rounded in
   `vision/faces.ts`, behind `native/faces.ts`'s `detectFaces`. Mattes: the person model (RVM
   MobileNetV3 fp32, 15 MB, GPL-3.0) downloaded on request as on the server (`stores/personModel.ts`:
   `.part`, resume, SHA-256, cancel, remove with every Matte), run by onnxruntime (1.31.0, the
   backend's; or, with react-native-sherpa-onnx in the build, the copy it bundles: see the module's
   build.gradle) on the CPU with matte.py's recurrent state, warm-up, rounding and pieces
   (`vision/mattes.ts`, `stores/mattes.ts`): frames decoded into one pipe, alphas written into another
   that ffmpeg encodes with matte.py's encoder; an image's one PNG; reversed copies joined with the
   concat demuxer (frames identical to the server's raw pipe, checked) and reversed by retimed.ts;
   failures kept beside their pieces until a Retry; the MatteRunner's queue, status, idle and sweep.
   Wired as the server wires it: a render and a drawn frame make the pieces their cut-out pictures
   lack and read them (rendering.matted in `drawingInputs`, its progress half of what is left before
   the Retimed copies); the preview-plan route lists the pieces and reversed copies its plan reads
   (editor.preview_mattes); a save (update, restore, new Candidate, Template applied) and a draft ask
   for the missing pieces (api._after_save, ask_mattes); opening a Job sweeps the unused ones. Routes:
   GET/POST/DELETE /models/person(/download), POST …/candidates/{id}/matte, GET
   /media/{id}/mattes/{name}. Checked against the backend's own code by
   `test/fixtures/make_vision_fixture.py` (command, timestamps, progress, faces; Matte sizes, frames,
   rates, commands; matte_reads, matted and preview_mattes over plan.json's plans) and, over real
   named pipes and a local ffmpeg, by test/local-vision.test.mjs. The Kotlin is compiled only by CI.
6. **Narration.** sherpa-onnx Kokoro voices.
   Done (2026-12-01), pending the CI build and a run on a phone: `narration.py`, `voices.py`, `kokoro.py`
   and `model_download.py` ported to `mobile/src/local/stores/narration.ts` (the one-at-a-time runner:
   sentences, native Speed or `atempo`, the two-pass loudnorm join, events, cancel, the retry after a
   passing failure, Voice samples kept per engine, Voice and language), `voices.ts` (Gemini TTS, the
   OpenAI-compatible /audio/speech service and ElevenLabs over `fetch`, with the server's error sorting,
   Retry-After and WAV/PCM decoding; the default engine) and `kokoro.ts` (the model's download with
   resume, checksum, unpack into staging and rename; KokoroSpeech), served by `routes/narration.ts`
   (GET /voices, Kokoro's download, cancel and removal, a Voice's sample, POST /narrations, its events
   and cancel). Kokoro runs in `modules/kokoro-tts`: sherpa-onnx 1.13.8 (the backend's release), the
   native library from its `sherpa-onnx-static-link-onnxruntime-1.13.8.aar` (onnxruntime linked in,
   no `libonnxruntime.so`, so it sits beside modules/vision's onnxruntime-android), fetched and checked
   by the module's build.gradle, with the release's own Kotlin API vendored; the .tar.bz2 is checked
   and unpacked natively (commons-compress for bzip2, a tar reader with the data filter's checks). The
   same Kokoro archive as the server, pinned as sherpa-onnx publishes it now (132,353,410 bytes,
   190 MB unpacked): it was re-uploaded on 2026-10-26 with a 54th speaker, so the server's pinned
   SHA-256 (132,303,094 bytes) no longer matches the download (backend/app/kokoro.py needs the new
   pin); speakers 0–52, the English Voices among them, are unchanged (checked in the model's metadata).
   The cloud services' keys are set in Pengaturan (`PUT /settings/voices`, the phone's own: the
   OpenAI-compatible base URL, model and key, and the ElevenLabs key, kept by expo-secure-store);
   Gemini TTS reads with the Gemini key. TTS_VOICES, TTS_STYLE, TTS_GEMINI_MODEL and ELEVENLABS_MODEL
   keep config.py's defaults. Checked against the backend's own code by
   `test/fixtures/make_narration_fixture.py`: sentences, file names, native Speeds, the Voice lists,
   the services' bodies, answers and failures, the refusals, the join's ffmpeg commands, and a real
   join made with a local ffmpeg, byte for byte. Kokoro's Kotlin and the module's Gradle build haven't
   been compiled here (no Android SDK): CI is their first build.
7. **Agent.** Gemini with the Agent's tools, the tools run against the local backend.
   Done (2026-12-01): `mobile/src/local/agent` and `routes/agent.ts` answer every Agent route
   (providers, keys, turns, cancel, revert/restore, transcript, Threads, attachments, the events
   stream with the backend's event names and payloads). The API tool loop (`loop.ts`) and its three
   adapters (`adapters.ts`: Gemini's streamGenerateContent, Anthropic Messages, OpenAI-compatible Chat
   Completions for DeepSeek and others) call the providers from the phone with `fetch`, streaming the
   replies (Expo's fetch reads `body.getReader()`), so text and thoughts reach the chat as they come.
   A key is the Agent's saved one (expo-secure-store; base URL and model in agent/credentials.json),
   else the phone's Settings' Gemini or LLM key (as the backend's `.env`). The ACP agents (Claude
   Code, Codex, Gemini CLI, Antigravity) are listed as the backend lists one not installed, and their
   turns, sign-ins and models refused as it refuses one (400 "… isn't installed: …"). The sixteen
   scoped tools (`tools.ts`, `views.ts`) call the local routes with X-Edit-Source agent and the
   turn's X-Edit-Tab, as the server's tools call its API; their names, descriptions and schemas are
   the backend's own (`assets/backend/agent-server.json`, written by `export_agent.py`).
   `test/fixtures/make_agent_fixture.py` checks against the backend: the tools and instructions, the
   system prompt byte for byte, a scripted turn through each adapter (request bodies, URLs, headers,
   events), 35 tool calls on a fixture Job (routes asked, bodies sent, results), the dry run's view of
   each fixture Preview Plan, show_ui specs, tool summaries, trimming and the chat's parts.
   Where the phone differs: a tool's result writes a whole float as an int (`2`, not `2.0`: the
   phone's JSON keeps no difference); a tool's arguments aren't checked by pydantic first (only the
   required ones), so a bad argument is refused by the route it reaches, in its words; edit_candidate
   sends the changes as given (the route fills the defaults the server's argument model fills);
   add_asset adds a file on the phone by its path; generate_speech follows the Narration's stream
   (`/narrations/{id}/events`); no Thread migration from the single-chat files (the phone never had
   them). Untested: live calls to the providers' APIs (only scripted streams).

Running in the background (2026-12-01, pending the CI build): long work (a Job's stages, render runs,
Whisper, the model downloads, Narrations, Mattes) begins a Work (`src/local/native/work.ts`,
reference-counted by `workTracker.ts`), which keeps `modules/work-service`'s foreground service
(mediaProcessing on Android 15+, dataSync on 10–14; a partial wake lock; a low-importance ongoing
notification, "Transcribing · 42%", a tap opens the app) running until a moment after the last ends;
POST_NOTIFICATIONS is asked once, the first time work starts. Replaces whisper.ts's keep-awake.

8. **YouTube links.** yt-dlp on the phone.
   Done (2026-12-01), pending the CI build and a run on a phone: `modules/yt-dlp` (Kotlin) runs
   youtubedl-android `io.github.junkfood02.youtubedl-android:library:0.18.1` (Maven Central, the
   maintained releases of yausername/youtubedl-android; JitPack's builds fail since 0.14.0): Python
   3.12, QuickJS (yt-dlp's JavaScript runtime for YouTube) and yt-dlp 2025.11.12, initialised as the
   module is created (Python unpacked into noBackupFilesDir), each run on a thread of its own, its
   stdout sent line by line, cancelled by process id on Stop. Its executables run from
   nativeLibraryDir, so the app extracts its native libraries (`plugins/withExtractedNativeLibs.js`:
   `expo.useLegacyPackaging=true`). Its `ffmpeg` module is left out (35.6 MB per ABI; its file
   names don't collide with FFmpegKit's, but the app has FFmpegKit): without ffmpeg yt-dlp downloads
   the formats it chose as separate files (`--no-abort-on-error`, the command line's default, makes
   "merging … but ffmpeg is not installed" a warning), and `stores/jobsPipeline.ts` merges them with
   FFmpegKit using the arguments yt-dlp's FFmpegMergerPP runs (or FFmpegVideoRemuxerPP's for a single
   non-mp4 format, FFmpegFixupM3u8PP's for an HLS mp4) into `source.mp4`, as the backend's
   VIDEO_FILE. `stores/youtube.ts` gives yt-dlp the backend's options as arguments (format, format
   sort, merge format, `source.%(ext)s`, json3 auto-captions in `<lang>-orig`/`<lang>` as escaped
   regexes, no playlists, `--cookies` with the uploaded cookies file; youtubedl-android adds
   `--cache-dir` in the app's cache, `--js-runtimes quickjs:…` and its `--ffmpeg-location`), has it
   print the chosen formats at `before_dl` and each progress report as JSON, and reads them with
   DownloadProgress's rules (progress in whole percents, as Pipeline._reporter); a failure is
   yt-dlp's first ERROR with the hint to update yt-dlp in Pengaturan. The video is read for its
   metadata as an upload is (and gets a preview copy if this phone can't play it); the transcribing
   stage parses the json3 captions (parse_json3) when there are some in the Job's language and
   "transcribe locally" is off, else Whisper runs with the server's reasons. A phone-only GET
   /system/yt-dlp (its version) and POST /system/yt-dlp/update (the latest stable release from
   GitHub; refused while a download runs) back the "Perbarui yt-dlp" button under Cookies YouTube in
   Pengaturan. Checked against the backend's own code by `test/fixtures/make_youtube_fixture.py`:
   the phone's arguments parsed by yt-dlp's parse_options into the backend's options, the lines
   yt-dlp prints from them, DownloadProgress's reports, the merger's, remuxer's and fixup's ffmpeg
   commands, the caption track and parse_json3; and, on a computer, a real download with the phone's
   arguments and no ffmpeg (two formats, then merged by the same arguments). Not ported: few-shot
   examples (no Reference Set on the phone, as in slice 3). The bundled yt-dlp (2025.11.12) found
   only YouTube's 360p format 18 in that check where 2026.08.19 found the 1080p-and-below DASH
   formats: update yt-dlp in Pengaturan after installing. Size: about 15 MB of native libraries per
   ABI (Python 14.3 MB, QuickJS 0.9 MB on arm64) and 3.2 MB of yt-dlp, plus Python unpacked on the
   phone; the APK's native libraries are now compressed (and extracted at install).

## What will be lost or weaker offline

- YouTube links and Gemini need the internet; a Job from a video on the phone transcribes offline.
- Clip choice, Hooks, posting copy and the Agent need the internet (Gemini) and a Gemini API key.
- Speed: Whisper small on a phone CPU takes several times the audio's length; long podcasts are slow.
- Size: models are downloaded after install (Whisper 75–500 MB, Kokoro 132 MB, 190 MB unpacked).

## Sources

- youtubedl-android: https://github.com/yausername/youtubedl-android ,
  https://repo1.maven.org/maven2/io/github/junkfood02/youtubedl-android/

- whisper.rn: https://github.com/mybigday/whisper.rn
- llama.rn: https://www.npmjs.com/package/llama.rn/
- react-native-sherpa-onnx: https://github.com/XDcobra/react-native-sherpa-onnx
- FFmpegKit retirement: https://arthenica.github.io/ffmpeg-kit/ , https://github.com/arthenica/ffmpeg-kit
- Chaquopy: https://www.github.com/chaquo/chaquopy
