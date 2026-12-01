// MediaPipe Tasks (modules/vision) logs its own usage to Google through the datatransport library:
// the app's package and version, the task and its running mode, and its timings and errors (no
// pictures). The owner turned that off. Without datatransport's TransportBackendDiscovery service,
// which names its backends, there is nowhere to send to: datatransport drops the batches it stored
// ("Unknown backend … deleting event batch"). Its upload scheduler is left in place, as scheduling a
// job for a service missing from the manifest would throw.
const { AndroidConfig, withAndroidManifest } = require("expo/config-plugins");

const DISCOVERY = "com.google.android.datatransport.runtime.backends.TransportBackendDiscovery";

module.exports = function withoutGoogleTelemetry(config) {
  return withAndroidManifest(config, (config) => {
    const manifest = config.modResults;
    manifest.manifest.$["xmlns:tools"] ??= "http://schemas.android.com/tools";
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
    application.service = (application.service ?? []).filter((service) => service.$["android:name"] !== DISCOVERY);
    application.service.push({ $: { "android:name": DISCOVERY, "tools:node": "remove" } });
    return config;
  });
};
