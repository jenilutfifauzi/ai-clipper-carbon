// Ported from frontend/src/pages/job/advanced/TakeButton.tsx (keep in step with the web).
import { LinearGradient } from "expo-linear-gradient";
import { ChevronDown, Loader2, Mic, Square, X } from "lucide-react-native";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Animated, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { FLOOR_DB } from "@/shared/pages/job/advanced/ballistics";
import type { RecordingSettings } from "@/shared/pages/job/advanced/recordingSettings";
import { AT_END_HINT, counting, holdsMicrophone, IDLE, recording, TAKE_WAITING, type TakeFlow } from "@/shared/pages/job/advanced/takeFlow";
import { Button, glass, Sheet, Spin, Switch, T } from "@/ui/components";
import { InfoTip, SelectField } from "@/ui/fields";
import { RADIUS, useTokens } from "@/ui/theme";

const unsubscribed = () => () => {};

/**
 * The mic button by the transport (GLOSSARY.md, Voiceover): it starts a Take at the playhead, counts
 * 3, 2, 1 (pressed again cancels), and while one records it reads Stop; from the countdown on the
 * microphone's level is beside it. Off while the playhead is `atEnd` of the Clip, with a hint. With no
 * `flow` (no microphone to be had: nativeTake.ts' nativeCanRecord) there is no button: a hint says how
 * to add a voice memo instead. The flow is made with nativeTake.ts' recorder and settings.
 */
export function TakeButton({ flow, atEnd = false, settings = null }: { flow: TakeFlow | null; atEnd?: boolean; settings?: RecordingSettings | null }) {
  const t = useTokens();
  const read = () => flow?.state ?? IDLE;
  const state = useSyncExternalStore(flow?.subscribe ?? unsubscribed, read, read);
  if (!flow) {
    return (
      <InfoTip label="Recording a Voiceover">
        Recording a Voiceover needs the microphone, which this device doesn't give AI Clipper. Record a voice memo instead, upload it in the Media tab's Audio, and
        mark its Music Clip Speech.
      </InfoTip>
    );
  }
  const taking = recording(state);
  // The seconds left of the countdown, while it runs.
  const left = state.phase === "countdown" ? state.left : null;
  // The microphone being asked for, or the Take uploading: the button waits, spinning.
  const pending = state.phase === "opening" || state.phase === "uploading";
  const off = state.phase === "idle" && atEnd;
  const label = taking ? "Stop the Take" : left !== null ? `Recording in ${left}: cancel` : state.phase === "uploading" ? "Uploading the Take" : "Record a Voiceover";
  const hint = taking
    ? "Stops the Take"
    : counting(state)
      ? "Cancels the countdown"
      : off
        ? AT_END_HINT
        : state.phase === "waiting"
          ? TAKE_WAITING
          : "Records a Voiceover from the playhead: a three-second countdown, then the picture rolls, its sound silent";
  const live = taking || left !== null;
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
      <Button
        variant="ghost"
        size="icon"
        onPress={() => void flow.press()}
        disabled={pending || off}
        // The web's hover title, read with the button's name.
        accessibilityLabel={`${label}. ${hint}`}
        style={live ? { borderRadius: 22, backgroundColor: t.fill } : undefined}
      >
        {pending ? (
          <Spin icon={Loader2} size={18} color={t.muted} />
        ) : taking ? (
          <Square size={16} color={t.danger} fill={t.danger} />
        ) : left !== null ? (
          // 3, 2, 1, read out as it goes.
          <View accessibilityLiveRegion="assertive">
            <T size="lg" weight="600" tone="danger" tabular>
              {String(left)}
            </T>
          </View>
        ) : (
          <Mic size={18} color={t.muted} />
        )}
      </Button>
      {settings ? <TakeSettingsButton settings={settings} busy={holdsMicrophone(state)} /> : null}
      {live ? <LevelBar read={() => flow.mic?.meter.left.level ?? FLOOR_DB} /> : null}
    </View>
  );
}

/**
 * The notice of a Take kept after its upload or its landing failed (the take flow's waiting state):
 * what went wrong, and Try again (uploads it, unless it already is, and lands it where it was
 * recorded), Save WAV (hands it to the share sheet) and Discard. It stays until one of them settles it,
 * above the editor's passing notices.
 */
export function WaitingTakeNotice({ flow }: { flow: TakeFlow | null }) {
  const t = useTokens();
  const insets = useSafeAreaInsets();
  const read = () => flow?.state ?? IDLE;
  const state = useSyncExternalStore(flow?.subscribe ?? unsubscribed, read, read);
  if (!flow || state.phase !== "waiting") return null;
  return (
    <View pointerEvents="box-none" style={{ position: "absolute", left: 0, right: 0, bottom: insets.bottom + 144, zIndex: 50, alignItems: "center", paddingHorizontal: 16 }}>
      <View
        accessibilityRole="alert"
        style={[
          glass(t),
          { backgroundColor: t.dialog, maxWidth: 512, flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, borderRadius: RADIUS.panel, paddingVertical: 8, paddingRight: 8, paddingLeft: 16 },
        ]}
      >
        <T size="sm" style={{ minWidth: 0, flexGrow: 1, flexShrink: 1, flexBasis: 160 }}>
          {`${state.why} It is kept here until you try again, save it or discard it.`}
        </T>
        <Button size="xs" onPress={() => void flow.retry()}>
          Try again
        </Button>
        <Button size="xs" variant="ghost" onPress={() => flow.save()}>
          Save WAV
        </Button>
        <Button variant="ghost" size="icon" onPress={() => flow.discard()} accessibilityLabel="Discard the Take">
          <X size={16} color={t.muted} />
        </Button>
      </View>
    </View>
  );
}

// How far along its bar `db` is, from 0 at FLOOR_DB to 1 at 0 dBFS.
const reach = (db: number) => Math.min(1, Math.max(0, (db - FLOOR_DB) / -FLOOR_DB));

/**
 * The microphone's level (`read`, in dB, through the Meters' ballistics, which the recorder keeps):
 * green to −12 dB, orange to −3 dB, red above, as the Meters' bars, left to right. Drawn on each frame
 * by an Animated value, without a re-render. Beside the button while a Take counts down or records,
 * and in the settings as the test meter.
 */
function LevelBar({ read, style }: { read: () => number; style?: StyleProp<ViewStyle> }) {
  const t = useTokens();
  const [width, setWidth] = useState(0);
  const level = useState(() => new Animated.Value(0))[0];
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => {
    let frame = 0;
    const draw = () => {
      level.setValue(reach(latest.current()));
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [level]);
  return (
    <View
      accessibilityRole="image"
      accessibilityLabel="The microphone's level"
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={[{ width: 64, height: 6, overflow: "hidden", borderRadius: 3, backgroundColor: t.fill }, style]}
    >
      <Animated.View style={{ position: "absolute", top: 0, bottom: 0, left: 0, overflow: "hidden", width: level.interpolate({ inputRange: [0, 1], outputRange: [0, width] }) }}>
        <LinearGradient
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 0 }}
          colors={[t.success, t.success, t.accent, t.accent, t.danger, t.danger]}
          locations={[0, 0.8, 0.8, 0.95, 0.95, 1]}
          style={[StyleSheet.absoluteFill, { right: undefined, width }]}
        />
      </Animated.View>
    </View>
  );
}

/**
 * The chevron beside the mic button, and its sheet of recording settings: the microphone (a phone
 * has the default one alone), "Hear the Clip (headphones)" and a test meter reading the microphone
 * while the sheet is open. Off, and closed, while a Take holds the microphone (`busy`: holdsMicrophone).
 */
export function TakeSettingsButton({ settings, busy = false }: { settings: RecordingSettings; busy?: boolean }) {
  const t = useTokens();
  const read = () => settings.state;
  const state = useSyncExternalStore(settings.subscribe, read, read);
  const [open, setOpen] = useState(false);

  // Inputs plugged in or pulled are listened for; the test meter lets go of the microphone when it goes.
  useEffect(() => {
    const unwatch = settings.watch();
    return () => {
      unwatch();
      settings.closeTest();
    };
  }, [settings]);

  // Open, the test meter reads the microphone; closed (by any means), it lets go of it.
  useEffect(() => {
    if (open) void settings.openTest();
    else settings.closeTest();
  }, [open, settings]);

  // A Take started closes it.
  useEffect(() => {
    if (busy) setOpen(false);
  }, [busy]);

  const options = [{ value: "", label: "Default" }, ...(state.inputs ?? []).map((input) => ({ value: input.deviceId, label: input.label }))];
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Recording settings"
        accessibilityHint="The microphone, Hear the Clip and a test meter"
        accessibilityState={{ disabled: busy, expanded: open }}
        disabled={busy}
        onPress={() => setOpen(true)}
        hitSlop={6}
        style={({ pressed }) => ({
          marginLeft: -6,
          width: 32,
          height: 32,
          flexShrink: 0,
          borderRadius: 16,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: pressed ? t.fill : "transparent",
          opacity: busy ? 0.5 : 1,
        })}
      >
        <ChevronDown size={16} color={t.muted} />
      </Pressable>
      <Sheet open={open} onClose={() => setOpen(false)} title="Recording settings">
        <View style={{ gap: 12, paddingHorizontal: 12, paddingBottom: 8 }}>
          <SelectField label="Microphone" value={settings.deviceId ?? ""} options={options} onChange={(value) => settings.choose(value || null)} />
          <Switch checked={state.hearClip} label="Hear the Clip (headphones)" onChange={(on) => settings.setHearClip(on)}>
            <View style={{ flexShrink: 1 }}>
              <T size="sm" weight="500">
                Hear the Clip (headphones)
              </T>
              <T size="xs" tone="muted">
                Its sound plays while you record. With speakers, leave it off: they would bleed into the microphone.
              </T>
            </View>
          </Switch>
          <View style={{ gap: 6 }}>
            <T size="sm" weight="500">
              Test
            </T>
            {state.error ? (
              <View accessibilityRole="alert">
                <T size="sm" tone="danger">{`Couldn't open the microphone: ${state.error}`}</T>
              </View>
            ) : (
              <LevelBar read={() => settings.testLevel()} style={{ width: "100%" }} />
            )}
          </View>
        </View>
      </Sheet>
    </>
  );
}
