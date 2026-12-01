// The phone's microphone for a Take (GLOSSARY.md, Take; ADR 0018), where the web has the browser's
// (frontend/src/pages/job/advanced/takeRecorder.ts' browserRecorder and recordingSettings.ts'
// browserSettings). expo-audio's AudioStream gives the microphone as raw PCM blocks, which the shared
// recorder (openTake) meters, keeps and writes as WAV, exactly as it does the browser's AudioWorklet's.
// The take flow (takeFlow.ts) and the recording settings (RecordingSettings) run unchanged on it.
import { AudioModule, requestRecordingPermissionsAsync, setAudioModeAsync } from "expo-audio";
import { Platform } from "react-native";

import type { NativeFile } from "@/shared/api";
import { RecordingSettings, type SettingsDevices } from "@/shared/pages/job/advanced/recordingSettings";
import type { Block, Capture, RecorderDeps } from "@/shared/pages/job/advanced/takeRecorder";
import { TAKE_RATE } from "@/shared/pages/job/advanced/voiceover";
import { bytesFile, shareFile } from "./nativeBlob";

/** Whether this phone can record a Take (voiceover.ts' canRecord, which asks the browser): Android and iOS can. */
export const nativeCanRecord = (): boolean => Platform.OS === "android" || Platform.OS === "ios";

// An error the take flow tells as "Couldn't open the microphone: …" (microphoneTrouble).
function trouble(message: string): Error {
  const error = new Error(message);
  error.name = "PhoneMicrophoneError";
  return error;
}

// What the shared recorder takes for the browser's MediaStream: it only stops its tracks (there is
// nothing to stop here: the AudioStream is let go by the capture) and asks its input latency (none
// reported: 0).
const NO_STREAM = { getTracks: () => [], getAudioTracks: () => [] } as unknown as MediaStream;

/**
 * The microphone asked for (Android's permission prompt the first time); the audio session set to
 * record. The phone has one input, the default: a chosen `deviceId` is never asked for.
 */
async function getUserMedia(): Promise<MediaStream> {
  const permission = await requestRecordingPermissionsAsync();
  if (!permission.granted) {
    throw trouble(
      permission.canAskAgain
        ? "it wasn't allowed. Record again, and allow the microphone."
        : "it is blocked for AI Clipper. Allow it in Android's settings (Apps › AI Clipper › Permissions), then record again.",
    );
  }
  await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
  return NO_STREAM;
}

/**
 * The phone's capture: an AudioStream of mono float PCM at 48 kHz (or the rate the hardware gives),
 * each buffer handed to `block` with its time on the stream's clock (seconds since it started), which
 * `now` reads too. Several channels, should the hardware give them, are mixed down to one.
 */
async function capture(_stream: MediaStream, block: Block): Promise<Capture> {
  const stream = new AudioModule.AudioStream({ sampleRate: TAKE_RATE, channels: 1, encoding: "float32" });
  const subscription = stream.addListener("audioStreamBuffer", (buffer) => {
    const raw = new Float32Array(buffer.data);
    const channels = Math.max(1, buffer.channels);
    if (channels === 1) return block(buffer.timestamp, raw);
    const mono = new Float32Array(Math.floor(raw.length / channels));
    for (let i = 0; i < mono.length; i++) {
      let sum = 0;
      for (let c = 0; c < channels; c++) sum += raw[i * channels + c];
      mono[i] = sum / channels;
    }
    block(buffer.timestamp, mono);
  });
  try {
    await stream.start();
  } catch (reason) {
    subscription.remove();
    stream.release();
    throw trouble(`it is in use (${(reason as Error)?.message ?? reason}). Close the other app using it (a call or another recorder), then record again.`);
  }
  const started = performance.now();
  let closed = false;
  return {
    now: () => (performance.now() - started) / 1000,
    rate: stream.sampleRate || TAKE_RATE,
    close: () => {
      if (closed) return;
      closed = true;
      subscription.remove();
      stream.stop();
      stream.release();
    },
  };
}

/** The recorder as the phone makes it (takeRecorder.ts' browserRecorder). */
export const nativeRecorder = (): RecorderDeps => ({ getUserMedia, capture });

// The phone's inputs as the settings list them: none but the default (the popover's "Default").
const PHONE_DEVICES: SettingsDevices = {
  enumerateDevices: async () => [],
  addEventListener: () => {},
  removeEventListener: () => {},
};

/** The recording settings as the phone makes them (recordingSettings.ts' browserSettings). */
export const nativeSettings = (busy: () => boolean) => new RecordingSettings({ devices: PHONE_DEVICES, recorder: nativeRecorder(), busy });

/** A Take's WAV written to the app's cache as `name`, for the upload (the take flow's `write`). */
export async function writeTake(wav: Uint8Array<ArrayBuffer>, name: string): Promise<NativeFile> {
  const file = bytesFile(wav, name);
  return { uri: file.uri, name, type: "audio/wav", size: wav.byteLength };
}

/** Save WAV of a waiting Take (the take flow's `save`): written to the cache and handed to the share sheet. */
export function saveTake(wav: Uint8Array<ArrayBuffer>, name: string): void {
  void shareFile(bytesFile(wav, name), name, "audio/wav").catch(() => {});
}
