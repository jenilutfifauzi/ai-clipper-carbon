// youtubedl-android pulls in Apache commons-compress, which names optional codecs (zstd-jni, XZ for
// Java) that the app never ships. R8 fails the release build on those missing classes, so tell it
// they are expected to be absent. commons-compress only reaches them when asked for .zst/.xz data.
const { withDangerousMod } = require("expo/config-plugins");
const fs = require("fs");
const path = require("path");

const MARKER = "# withR8DontWarn";
const RULES = `${MARKER}
-dontwarn com.github.luben.zstd.**
-dontwarn org.tukaani.xz.**
`;

module.exports = function withR8DontWarn(config) {
  return withDangerousMod(config, [
    "android",
    async (config) => {
      const file = path.join(config.modRequest.platformProjectRoot, "app", "proguard-rules.pro");
      const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
      if (!current.includes(MARKER)) fs.writeFileSync(file, `${current.replace(/\n*$/, "\n")}\n${RULES}`);
      return config;
    },
  ]);
};
