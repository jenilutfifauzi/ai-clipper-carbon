// The render port's files (src/local/render/io.ts) over expo-file-system: plain filesystem paths, as
// ffmpeg is given them, turned into file:// URIs for expo's File and Directory. Provided on import.

import { Directory, File, Paths } from "expo-file-system";

import { provideRenderIo, type RenderIo } from "../render/io";
import { newHexId } from "../storage";

// A filesystem path as the file:// URI expo-file-system takes, and back.
export const uriOf = (path: string): string => (path.startsWith("file://") ? path : `file://${encodeURI(path)}`);
export const pathOf = (uri: string): string => (uri.startsWith("file://") ? decodeURIComponent(uri.slice("file://".length).replace(/^\/*/, "/")) : uri);

function isDirectory(path: string): boolean {
  return new Directory(uriOf(path)).exists;
}

function ensureParent(file: File): void {
  const parent = file.parentDirectory;
  if (!parent.exists) parent.create({ intermediates: true, idempotent: true });
}

export const expoIo: RenderIo = {
  readText: (path) => new File(uriOf(path)).text(),
  readBytes: (path) => new File(uriOf(path)).bytes(),
  async writeText(path, text) {
    const file = new File(uriOf(path));
    ensureParent(file);
    if (!file.exists) file.create();
    file.write(text);
  },
  async writeBytes(path, bytes) {
    const file = new File(uriOf(path));
    ensureParent(file);
    if (!file.exists) file.create();
    file.write(bytes);
  },
  async exists(path) {
    return new File(uriOf(path)).exists || isDirectory(path);
  },
  async remove(path) {
    if (isDirectory(path)) new Directory(uriOf(path)).delete();
    else {
      const file = new File(uriOf(path));
      if (file.exists) file.delete();
    }
  },
  async rename(from, to) {
    const target = new File(uriOf(to));
    ensureParent(target);
    if (target.exists) target.delete();
    new File(uriOf(from)).moveSync(target);
  },
  async copy(from, to) {
    if (isDirectory(from)) {
      const target = new Directory(uriOf(to));
      if (target.exists) target.delete();
      new Directory(uriOf(from)).copySync(target);
      return;
    }
    const target = new File(uriOf(to));
    ensureParent(target);
    new File(uriOf(from)).copySync(target, { overwrite: true });
  },
  async makeDir(path) {
    const directory = new Directory(uriOf(path));
    if (!directory.exists) directory.create({ intermediates: true, idempotent: true });
  },
  async list(path) {
    const directory = new Directory(uriOf(path));
    return directory.exists ? directory.list().map((entry) => entry.name) : [];
  },
  async tempDir(prefix) {
    const directory = new Directory(Paths.cache, `${prefix}${newHexId(12)}`);
    directory.create({ intermediates: true, idempotent: true });
    return pathOf(directory.uri).replace(/\/$/, "");
  },
};

provideRenderIo(expoIo);
