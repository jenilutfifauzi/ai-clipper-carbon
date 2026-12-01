#!/usr/bin/env bash
# Installs the APK on the running emulator and checks that the app really opens: the process stays
# alive, nothing crashed, and its first screen (and Local Render, when it can be reached) shows.
#
#   smoke-test.sh <apk> [mode: local|server]
#
# local (the default): a build that runs on its own (the local backend, no sign-in) opens on Home.
# server: a build made with EXPO_PUBLIC_USE_SERVER=1 waits, signed out, on the Masuk screen.
set -euo pipefail

apk="$1"
mode="${2:-local}"
package="id.web.sistems.aiclipcarbon"
out="${RUNNER_TEMP:-/tmp}/smoke"
mkdir -p "$out"

screen_text() {
  adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 || true
  adb shell cat /sdcard/ui.xml 2>/dev/null || true
}

# Waits until the screen shows the text, or fails with the evidence saved.
expect_text() {
  local text="$1" name="$2"
  for _ in $(seq 1 30); do
    if screen_text | grep -q "$text"; then
      adb exec-out screencap -p > "$out/$name.png" || true
      echo "ok: \"$text\" is on screen"
      return 0
    fi
    sleep 2
  done
  adb exec-out screencap -p > "$out/$name-failed.png" || true
  screen_text > "$out/$name-failed.xml"
  adb logcat -d > "$out/logcat.txt" || true
  echo "FAILED: \"$text\" never appeared; see the smoke-test artifact" >&2
  return 1
}

adb logcat -c
adb install -r "$apk"
adb shell monkey -p "$package" -c android.intent.category.LAUNCHER 1 >/dev/null

case "$mode" in
  local)
    # No sign-in: Home's New Clips form is the first screen; Local Render is reached from Pengaturan.
    expect_text "New Clips" home
    adb shell am start -W -a android.intent.action.VIEW -d "aiclipcarbon://local-render" "$package" >/dev/null
    expect_text "Pilih video dari galeri" local-render
    ;;
  server)
    # Signed out, the app waits on the Masuk screen; Clerk has loaded once it shows.
    expect_text "Masuk untuk melanjutkan" home-signed-out
    ;;
  *)
    echo "Unknown mode \"$mode\": expected local or server" >&2
    exit 2
    ;;
esac

adb logcat -d > "$out/logcat.txt"
if grep -q "FATAL EXCEPTION" "$out/logcat.txt"; then
  echo "FAILED: the app crashed" >&2
  grep -A 25 "FATAL EXCEPTION" "$out/logcat.txt" >&2
  exit 1
fi
if ! adb shell pidof "$package" >/dev/null; then
  echo "FAILED: the app is no longer running" >&2
  exit 1
fi
echo "Smoke test passed."
