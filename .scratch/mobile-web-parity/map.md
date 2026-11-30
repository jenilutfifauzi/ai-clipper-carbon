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
| ProjectClipsPage | `app/projects/[jobId]/clips.tsx` | todo |
| NotFound | `app/+not-found.tsx` | todo |
| JobPage: StageProgress, JobStatusNotes, Stop/Continue/Retry | `app/jobs/[jobId].tsx` | notes ported; page todo (old screen still there) |
| Review: CandidateList, CandidateEditor, HookEditor, TranscriptPicker, PreviewPlayer | | todo |
| Clips, RenderButton, ExportPresetsSheet, downloads, SaveAudio | | todo |
| ApplyTemplateDialog | | todo |
| editor/* (ClipPreview, StageEdit, Timeline, caption/hook/watermark/picture panels, preview plan) | | todo — largest; needs a native preview (expo-video + overlay layers) |
| advanced/* (AdvancedEdit phone layout, tracks, inspector sheets, media library, music, narrate, transitions, effects, keyframes, templates) | | todo |
| advanced/agent/* (Agent tab, composer, stream) | | todo |

## Order (one slice per loop iteration)

1. Job page shell + StageProgress + Review list (CandidateList) + Clips/Render/Export.
2. CandidateEditor + HookEditor + TranscriptPicker with the native preview player.
3. ProjectClipsPage, NotFound.
4. Advanced Edit phone layout: player, timeline, toolbar, bottom sheets; then each panel.
5. Agent tab.

## Verification

Each slice: `npm run typecheck`, `npm run test:unit`, `npx expo export --platform android`.
Device/emulator runs are not available in this environment; say so rather than claiming them.
