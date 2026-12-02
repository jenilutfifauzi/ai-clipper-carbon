// The ffmpeg of a 32-bit phone (modules/ffmpeg-runner's BundledFfmpeg.kt) is youtubedl-android's:
// libffmpeg.so, libffprobe.so and libffmpeg.zip.so, 30 to 39 MB per ABI. The 64-bit ABIs run FFmpegKit
// and never open those files, so they are left out of the APK for every ABI but armeabi-v7a.
const { withAppBuildGradle } = require("expo/config-plugins");

const MARKER = "// withFfmpegFor32Bit";
const FILES = ["libffmpeg.so", "libffprobe.so", "libffmpeg.zip.so"];
const ABIS = ["arm64-v8a", "x86", "x86_64"];
const excludes = ABIS.flatMap((abi) => FILES.map((file) => `'**/${abi}/${file}'`)).join(", ");
const BLOCK = `
${MARKER}
android {
    packagingOptions {
        jniLibs {
            excludes += [${excludes}]
        }
    }
}
`;

module.exports = function withFfmpegFor32Bit(config) {
  return withAppBuildGradle(config, (config) => {
    if (!config.modResults.contents.includes(MARKER)) config.modResults.contents += BLOCK;
    return config;
  });
};
