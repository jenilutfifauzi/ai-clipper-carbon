# Mobile, fully offline: the clipper on the phone

Status: needs-triage

## Destination

The Android app works with no server and no account: no Clerk sign-in, no FastAPI, no tunnel. A
video picked from the phone becomes Candidates, is edited in the same native screens (PR #38), and is
rendered on the phone. Decided by the owner (2026-12-01): "sementara semua full offline".

## Why it is a rewrite, not a switch

The backend (`backend/app`, ~33k lines of Python) needs, besides FastAPI and SQLite:

| Backend piece | What it uses | Offline Android alternative |
| --- | --- | --- |
| Transcription (`transcriber.py`, Silero VAD) | faster-whisper / mlx-whisper | **sherpa-onnx** (Whisper or SenseVoice ONNX + Silero VAD), via `react-native-sherpa-onnx`; or `whisper.rn` (whisper.cpp, CPU only on Android) |
| Clip scoring, Hooks, planner, posting copy, Agent (`selection.py`, `planner.py`, `agent/`) | Cloud LLM (DeepSeek / Gemini / Anthropic) | **llama.rn** (llama.cpp, GGUF, e.g. a 1.7B–4B model, 1–2.5 GB download); quality and speed well below the cloud LLM. Fallback: rule-based scoring from the transcript |
| Rendering (`renderer.py`, `rendering.py`, effects, grades, captions) | ffmpeg | **Media3 Transformer** (already used by Local Render: crop, scale, overlays, compositions). FFmpegKit was archived 2026-07; FFmpegKitNext ships as source only |
| Narration / voices (`kokoro.py`, `narration.py`) | sherpa-onnx Kokoro | **sherpa-onnx Kokoro** (same model family), via `react-native-sherpa-onnx` |
| Faces, people, mattes (`person_model.py`, `matte.py`, Split layouts) | mediapipe, onnxruntime, opencv | **ML Kit** face detection / subject segmentation, or MediaPipe Tasks for Android |
| Storage (`storage.py`, `database.py`) | SQLite + files on disk | **expo-sqlite** + **expo-file-system** |
| YouTube URLs (`references.py`) | yt-dlp | none offline: only videos already on the phone |

Running the Python backend inside the APK (Chaquopy) was considered and set aside: faster-whisper
(CTranslate2), mediapipe and opencv-contrib 5 have no known Android builds, ffmpeg would still have to
be shipped as a binary, and the APK would carry Python plus every model.

## Shape

The native screens keep calling `mobile/src/shared/api.ts`'s `api`. Behind it, a **local backend**
(TypeScript over expo-sqlite and files, plus native modules) answers the same calls the FastAPI does,
so the 30k ported UI lines stay as they are. `NativeEventSource` streams become local event emitters.

## Slices

1. **No sign-in, local store.** Drop Clerk from the app; `api` answers from expo-sqlite: Jobs from a
   picked video, Candidates, Revisions, settings, presets, Looks, logos, fonts, Media Library.
2. **Transcribe on the phone.** Decode audio to 16 kHz PCM (MediaCodec), VAD + Whisper via sherpa-onnx;
   model downloaded once in Pengaturan (tiny/base/small, multilingual for Indonesian).
3. **Choose Candidates on the phone.** llama.rn with a downloaded GGUF model running the backend's
   prompts (`prompts.py`, `fewshot.py`); a rule-based fallback when no model is downloaded.
4. **Render on the phone.** Extend the Media3 module from Local Render to the backend's render plan:
   9:16 reframing, captions and their styles, Hook titles, logos, text layers, music and mixing,
   transitions; then grades and effects as GL shader effects.
5. **Faces and Layouts.** ML Kit faces for reframing and Split 2/3; subject segmentation for mattes.
6. **Narration.** sherpa-onnx Kokoro voices.
7. **Agent.** llama.rn with the Agent's tools, within what a small model can do.

## What will be lost or weaker offline

- YouTube links: no download without the internet.
- Clip choice, Hooks, captions copy and the Agent: a phone-sized model instead of a cloud LLM.
- Speed: Whisper small on a phone CPU takes several times the audio's length; long podcasts are slow.
- Size: models are downloaded after install (Whisper 75–500 MB, LLM 1–2.5 GB, Kokoro ~350 MB).

## Sources

- whisper.rn: https://github.com/mybigday/whisper.rn
- llama.rn: https://www.npmjs.com/package/llama.rn/
- react-native-sherpa-onnx: https://github.com/XDcobra/react-native-sherpa-onnx
- FFmpegKit retirement: https://arthenica.github.io/ffmpeg-kit/ , https://github.com/arthenica/ffmpeg-kit
- Chaquopy: https://www.github.com/chaquo/chaquopy
