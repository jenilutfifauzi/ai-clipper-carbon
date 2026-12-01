import { NativeModule, requireOptionalNativeModule } from "expo";

type WorkServiceEvents = {
  // Android 15+ stopped the service at its type's time limit (6 hours a day in the background).
  onTimeout: () => void;
};

declare class WorkServiceModule extends NativeModule<WorkServiceEvents> {
  // Start the foreground service showing `title`, `text` and `percent` (0–100; null for an
  // indeterminate bar), or show them when it runs: false when Android refused to start it (the app
  // is in the background on Android 12+).
  start(title: string, text: string | null, percent: number | null): boolean;
  // Show new content in the running service's notification; nothing when it isn't running.
  update(title: string, text: string | null, percent: number | null): void;
  // Stop the service (once it has started, if it is starting), its notification and wake lock gone.
  stop(): void;
}

// Null in a build without the module (Expo Go).
export default requireOptionalNativeModule<WorkServiceModule>("WorkService");
