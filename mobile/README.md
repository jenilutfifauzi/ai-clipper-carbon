# AI Clipper Carbon — Android

A native Android (Expo/React Native) port of the web app, screen for screen: the same tokens, copy, flows and functions as the web's phone layout, drawn natively (no WebView). It also keeps the on-device Local Render (Media3) as a phone-only extra, opened from Pengaturan.

## Configure and build

```sh
cd mobile
npm ci
cp .env.example .env.local
# Edit .env.local with the two public configuration values below.
npm run typecheck
npm run test:unit
npm run android
```

| Variable                            | Value                                                                                 |
| ----------------------------------- | ------------------------------------------------------------------------------------- |
| `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` | Clerk publishable key for the native app. Never use a Clerk secret key in the client. |
| `EXPO_PUBLIC_API_BASE_URL`          | HTTPS FastAPI origin, for example `https://api.example.com`; do not append `/api`.    |

Use a reachable HTTPS API host when testing on a physical phone; `localhost` on a phone points to the phone itself. The client sends Clerk Bearer tokens to FastAPI. `EXPO_PUBLIC_*` values are included in the app bundle, so set production values in the Android/EAS build environment and keep `.env.local` out of Git.

## Clerk Dashboard setup

Complete these steps before attempting sign-in; see Clerk's [Expo quickstart](https://clerk.com/docs/expo/getting-started/quickstart) and [production deployment guide](https://clerk.com/docs/guides/development/deployment/expo) for the current UI:

1. In **Native applications**, enable **Native API**. Clerk warns that this opens a public request pathway that bypasses browser-based CAPTCHA challenges, so review the instance's abuse protections before enabling it.
2. Add the Android app to **Native applications**. Set both the Android namespace and package name to `id.web.sistems.aiclipcarbon` (the `android.package` value in `app.json`).
3. For social/enterprise SSO, add `aiclipcarbon://sso-callback` under **Allowlist for mobile SSO redirect**. The app's `scheme` is `aiclipcarbon`; Expo's native `useSSO()` default callback path is `sso-callback`. If the configured Clerk flow produces a different callback, allowlist that exact callback instead.
4. In **API keys**, copy the instance's publishable key into `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY` in `mobile/.env.local`. Never put a Clerk secret key in the app. Enable the sign-in methods and provider credentials that the app should offer; `AuthView` displays the enabled methods.
5. On the FastAPI deployment, keep `CLERK_AUTHORIZED_PARTIES` explicit. Verify the authorized-party value from a real native sign-in/API request, then add only that exact value to the server allowlist. Do not disable or wildcard the allowlist.

**Verification status:** CI builds the release APK and opens it on an Android 14 emulator (home and Local Render screens). Native sign-in → FastAPI, a real device render, saving to the gallery and sharing have not been end-to-end tested. The native Clerk `AuthView` is currently beta; testing sign-in requires the dashboard setup above and real public app configuration.

A development build is required: Expo Go does not include Clerk's native `AuthView` or this repository's Kotlin Media3 module. `npm run android` creates the ignored `android/` project when needed, builds the app, and installs it on an attached Android device/emulator. Use `npm run start` for JavaScript-only iteration; rebuild with `npm run android` after changing Kotlin or native dependencies.

## Current functionality

Mirrors the web (`frontend/src`) route for route: Home (New Clips, Recent Jobs), Projects (new Project, opening, exports), Pengaturan, the Job page (live stages, Stop/Continue/Retry, Review with save/merge/Restore, Apply Template, Render with Export Presets, Clips with downloads and posting copy), the Candidate editor (preview drawn from the Preview Plan with on-stage editing, Text/Captions/Hook/Watermark/Transitions/Color/Trim tabs, Transcript Picker, Timeline, Revision History) and the Advanced Edit in the web's phone layout (Timeline and Tracks, toolbar sheets, Inspector, Asset Panel, Media Library, Narrate, voiceover Takes, Agent chat).

The port's map, conventions and every known approximation (colour grades, video effects, no master bus or meters, keyboard-only behaviours) are in `.scratch/mobile-web-parity/map.md`. Pure logic is mirrored from `frontend/src` into `src/shared/` at the same paths; keep the two in step.

**Verification status:** type-check, unit tests and the Android bundle (`npx expo export --platform android`) pass. The port has not yet been run on a device or emulator.

The Local Render screen (Pengaturan → Buka Local Render) still trims and 9:16-crops one gallery video on the phone with AndroidX Media3, with manual timed captions, a hook and a text watermark; the selected source is not uploaded.

## A build without configuration

Both `EXPO_PUBLIC_*` values are optional at build time. Without them the app still opens: the home screen says sign-in is not configured and offers only Local Render, which needs no account or server. `EXPO_PUBLIC_API_BASE_URL` must be an HTTPS origin; plain `http://` is accepted only in a development build, because the client sends the Clerk session token to it.

## APK releases

`.github/workflows/android-release.yml` runs on pushes that touch `mobile/` (on the branches it lists) and on manual runs. It type-checks, runs the unit tests, builds a release APK (arm64-v8a, armeabi-v7a, x86_64), installs it on an emulator with `scripts/smoke-test.sh`, and uploads the APK as a workflow artifact. It publishes a GitHub **pre-release** with the APK only for a manual run or a push whose commit message contains `[apk]`.

| Repository setting                                    | Kind     | Effect                                                         |
| ----------------------------------------------------- | -------- | -------------------------------------------------------------- |
| `EXPO_PUBLIC_CLERK_PUBLISHABLE_KEY`                   | Variable | Enables sign-in in the built APK.                              |
| `EXPO_PUBLIC_API_BASE_URL`                            | Variable | Enables AI Jobs in the built APK.                              |
| `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` | Secrets  | Sign with your own keystore. Without them the APK is signed with the debug key and is for testing only. |

Release builds keep Expo's default R8 minification. The manifest still declares the media-library read permissions the `expo-media-library` plugin adds, although the app only saves (write-only) and picks through the system photo picker; removing them needs a device check that saving still works.
