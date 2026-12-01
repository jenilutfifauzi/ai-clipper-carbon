// R8 renames and strips what the app's libraries reach by reflection or from native code: MediaPipe's
// protobuf-lite messages look their fields up by name ("Field platform_ for y96 not found" when
// Preparing a clip), and sherpa-onnx, whisper.rn, FFmpegKit, youtubedl-android and onnxruntime call
// into Java by name from their JNI. Their consumer rules didn't cover it, so the release build is
// not minified: a larger APK that runs. Turn it back on only with each library's keep rules checked
// on a phone.
const { withGradleProperties } = require("expo/config-plugins");

module.exports = function withoutMinify(config) {
  return withGradleProperties(config, (config) => {
    const properties = config.modResults.filter((item) => !(item.type === "property" && item.key === "android.enableMinifyInReleaseBuilds"));
    properties.push({ type: "property", key: "android.enableMinifyInReleaseBuilds", value: "false" });
    config.modResults = properties;
    return config;
  });
};
