// yt-dlp on the phone (modules/yt-dlp, youtubedl-android) runs Python and QuickJS as executables
// shipped as native libraries (libpython.so, libqjs.so), started from the app's nativeLibraryDir:
// the one place an app may run files from. They are there only when the APK's native libraries are
// extracted at install (android:extractNativeLibs="true"), which AGP turns off by default. Expo's
// app/build.gradle sets `packagingOptions.jniLibs.useLegacyPackaging` from the `expo.useLegacyPackaging`
// property (what expo-build-properties' android.useLegacyPackaging writes): set here. The native
// libraries are then stored compressed in the APK and extracted at install.
const { withGradleProperties } = require("expo/config-plugins");

module.exports = function withExtractedNativeLibs(config) {
  return withGradleProperties(config, (config) => {
    const properties = config.modResults.filter((item) => !(item.type === "property" && item.key === "expo.useLegacyPackaging"));
    properties.push({ type: "property", key: "expo.useLegacyPackaging", value: "true" });
    config.modResults = properties;
    return config;
  });
};
