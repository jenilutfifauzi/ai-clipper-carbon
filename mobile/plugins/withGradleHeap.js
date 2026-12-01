// The release build without R8 (withoutMinify) packs every library's native code and a larger dex for
// four ABIs, and Gradle's default heap from Expo's template (2 GB) ran out in
// mergeReleaseNativeDebugMetadata and packageRelease ("Java heap space"). GitHub's runners have 16 GB.
const { withGradleProperties } = require("expo/config-plugins");

module.exports = function withGradleHeap(config) {
  return withGradleProperties(config, (config) => {
    const properties = config.modResults.filter((item) => !(item.type === "property" && item.key === "org.gradle.jvmargs"));
    properties.push({ type: "property", key: "org.gradle.jvmargs", value: "-Xmx5g -XX:MaxMetaspaceSize=1g" });
    config.modResults = properties;
    return config;
  });
};
