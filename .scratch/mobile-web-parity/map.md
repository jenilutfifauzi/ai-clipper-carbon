# Mobile ↔ web parity — map

Status: ready-for-agent

## Destination

The native Android app (`mobile/`, Expo/React Native) matches the web frontend (`frontend/src`)
screen for screen: the same tokens (black/white/systemOrange on glass, dark and light), the same
copy, the same flows and the same functions, drawn natively. The web's **phone layout** is the
reference where the web has one (the Advanced Edit's bottom sheet and phone toolbar).

Decided by the owner (2026-12-01): a native port, not a WebView/PWA wrapper. The on-device Local
Render (Media3) stays as a phone-only extra, reached from Pengaturan.

## How it is ported

- `mobile/src/shared/` mirrors `frontend/src`'s paths, so the copied modules' relative imports hold.
  Every DOM-free `.ts` module is there; the ones that import a `.tsx` (most of `advanced/`, a few of
  `editor/`) were left out and come with the slice that ports their `.tsx`.
- Pure logic is copied from `frontend/src` into `mobile/src/shared/` with a "Ported from" header and
  only the phone's differences (server origin, Bearer token on uploads/SSE/images, `NativeFile`).
  Keep them in step with the web.
- `NativeEventSource` (`mobile/src/shared/eventSource.ts`) stands in for EventSource, so the web's
  stream hooks port unchanged.
- `mobile/src/ui/` is the design system: `theme.tsx` (tokens.css), `components.tsx` (Button, Panel,
  Segmented, Switch, Select, Sheet, ConfirmDialog, ProgressBar, Skeleton, StatusBadge, Field),
  `Shell.tsx` (header + page), `ApiImage.tsx`.
- Routes mirror the web's (`main.tsx`): `/`, `/projects`, `/projects/[jobId]`,
  `/projects/[jobId]/clips`, `/settings`, `/jobs/[jobId]`,
  `/jobs/[jobId]/candidates/[candidateId]/advanced`.

## Screens

| Web | Mobile | State |
| --- | --- | --- |
| Signed-out welcome (`main.tsx`) | `ui/Welcome.tsx` | done |
| App shell header (`App.tsx`) | `ui/Shell.tsx` | done (nav labels icon-only under 430 dp) |
| Home: NewJobForm, RecentJobs, FileDrop, TemplateField | `app/index.tsx`, `features/home/*` | done |
| SettingsPage | `app/settings.tsx` | done (+ Local Render entry) |
| ProjectsPage: NewProject, RecentJobs project | `app/projects/index.tsx` | done |
| ProjectOpening | `app/projects/[jobId]/index.tsx` | done |
| ProjectClipsPage | `app/projects/[jobId]/clips.tsx` | done |
| NotFound | `app/+not-found.tsx` | done |
| JobPage: StageProgress, JobStatusNotes, Stop/Continue/Retry | `app/jobs/[jobId]/index.tsx`, `features/job/*` | done |
| Review: save/merge/Revision restore, CandidateList, ApplyTemplateDialog | `features/job/Review.tsx` … | done |
| CandidateEditor, HookEditor, TranscriptPicker, PreviewPlayer, RevisionHistory | `features/job/*`, `features/editor/*` | done: all seven tabs, presets, revision history, preview notes |
| Clips, RenderButton, ExportPresetsSheet, downloads, SaveAudio | `features/job/*`, `ui/files.ts` | done (video → gallery, other files → share sheet) |
| editor/* (ClipPreview, StageEdit, Timeline, ScenesTrack, style panels, SaveFrame) | `features/editor/*` | ported; approximations below |
| advanced/* (AdvancedEdit phone layout, tracks, inspector sheets, media library, music, narrate, transitions, effects, keyframes, templates) | `app/jobs/[jobId]/candidates/[candidateId]/advanced.tsx`, `features/advanced/*` (shell: `AdvancedEdit.tsx`, `Chrome.tsx`) | ported; approximations below |
| advanced/agent/* (Agent tab, composer, stream) | `features/advanced/agent/*` (in the Edit sheet's Agent tab) | ported |

## Known approximations (no device run yet)

- Preview playback: `nativeMedia.ts` adapts expo-video players to the `HTMLVideoElement` subset the
  shared `Playback` drives; `currentTime` is interpolated from `timeUpdate`, `seeked` is a 140 ms
  timer. One player per panel a Scene needs (1–3).
- Grades: exposure/brightness/contrast/saturation as RN `filter`s, temperature/tint/fade as layers,
  vignette drawn; highlights/shadows/whites/blacks/sharpen and imported LUTs not drawn. Video
  Effects, background removal, the eyedropper and SVG-filter transitions are not drawn.
- Blur layout needs Android 12+ (`filter: blur`).
- Sound: no master bus or meters; volume capped at 1; keyed volume set per tick.
- Keyboard-only behaviours (⌘B, arrows, Esc, Shift-select) are buttons or gestures instead.
- `shared/remembered.ts` keeps choices for the app's life only (no localStorage on a phone).
- DOM-using shared modules: none touches the DOM at module load; their DOM functions aren't called on a
  phone (fullscreen.ts isn't imported; the shell has its own full screen and controls timer).
- Advanced Edit shell: phone layout only (no Workspace panels, Dividers, bottom tabs, shortcuts, context
  menu, drag and drop). Full screen is the player alone over the screen (no Fullscreen API). A Take's
  "silence the Clip" mutes every player (`nativeMedia.ts` `holdSound`). Save sound as WAV goes to the
  share sheet. The Agent's cursor finds only the Video Track's row (Segments, Transitions); for other
  items it stays on its last row. Leaving with a Take under way asks in a dialog (web: beforeunload).
  Android back closes an open sheet, then full screen, then leaves for the Job (`router.dismissTo`).

## Order (one slice per loop iteration)

1. ~~Job page shell + StageProgress + Review list (CandidateList) + Clips/Render/Export.~~
2. ~~CandidateEditor + HookEditor + TranscriptPicker with the native preview player.~~
3. ~~ProjectClipsPage, NotFound.~~
4. ~~Advanced Edit phone layout: player, timeline, toolbar, bottom sheets; then each panel.~~
5. ~~Agent tab.~~

## Verification

Each slice: `npm run typecheck`, `npm run test:unit`, `npx expo export --platform android`.
Device/emulator runs are not available in this environment; say so rather than claiming them.
