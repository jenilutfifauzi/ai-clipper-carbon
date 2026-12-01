// Provides the phone's ffmpeg (ffmpeg.ts) from modules/ffmpeg-runner, with the fonts directory libass
// and drawtext see: the bundled Faces' files copied out of the app's assets into files once (again
// when the app ships other files), registered with fontconfig beside the imported Faces' folder.

import { Asset } from "expo-asset";
import { Directory, File, Paths } from "expo-file-system";

import FfmpegRunnerModule from "../../../modules/ffmpeg-runner";
import FACES from "../../../assets/backend/fonts/faces.json";
import { dataDir, ensureDir } from "../storage";
import { IMPORTED_DIR } from "../stores/fonts";
import { BUNDLED_FONT_FILES } from "../stores/fontsBundled";
import { trackWork } from "../../ui/playbackLog";
import { provideFfmpeg, type FfmpegRunner } from "./ffmpeg";
import { filePath, nativeFfmpegRunner, type FfmpegNative } from "./ffmpegRunner";

const FONTS = new Directory(Paths.document, "ffmpeg-fonts");
// The files the copy was made of: copied again when it differs.
const STAMP = ".stamp.json";

function stampOf(): string {
  const shipped = (FACES as { file: string; file_sha256: string }[]).map((face) => [face.file, face.file_sha256]);
  return JSON.stringify(shipped.filter(([file]) => file in BUNDLED_FONT_FILES).sort());
}

async function copyBundledFonts(): Promise<Directory> {
  const stampFile = new File(FONTS, STAMP);
  const stamp = stampOf();
  if (FONTS.exists && stampFile.exists && stampFile.textSync() === stamp) {
    const missing = Object.keys(BUNDLED_FONT_FILES).some((name) => !new File(FONTS, name).exists);
    if (!missing) return FONTS;
  }
  if (FONTS.exists) FONTS.delete();
  ensureDir(FONTS);
  for (const [name, module] of Object.entries(BUNDLED_FONT_FILES)) {
    const asset = await Asset.fromModule(module).downloadAsync();
    if (!asset.localUri) throw new Error(`The bundled font ${name} couldn't be read`);
    await new File(asset.localUri).copy(new File(FONTS, name));
  }
  stampFile.create();
  stampFile.writeSync(stamp);
  return FONTS;
}

async function fontsDir(): Promise<string> {
  const bundled = await copyBundledFonts();
  const imported = ensureDir(dataDir(IMPORTED_DIR));
  await FfmpegRunnerModule!.setFontDirectoriesAsync([filePath(bundled.uri), filePath(imported.uri)]);
  return filePath(bundled.uri).replace(/\/$/, "");
}

// What an ffmpeg run is called in the playback log: its input and output files.
function described(args: string[]): string {
  const name = (path: string | undefined) => (path ?? "?").split("/").pop();
  const input = args.indexOf("-i");
  return `ffmpeg ${name(input >= 0 ? args[input + 1] : undefined)} -> ${name(args[args.length - 1])}`;
}

function logged(runner: FfmpegRunner): FfmpegRunner {
  return {
    ...runner,
    async ffmpeg(args, options) {
      const done = trackWork(described(args));
      try {
        return await runner.ffmpeg(args, options);
      } finally {
        done();
      }
    },
  };
}

provideFfmpeg(logged(nativeFfmpegRunner(FfmpegRunnerModule as FfmpegNative | null, fontsDir)));

// FFmpegKit's version and ABI, or why it didn't load; null without the module.
export function ffmpegInfo() {
  return FfmpegRunnerModule ? FfmpegRunnerModule.infoAsync() : Promise.resolve(null);
}
