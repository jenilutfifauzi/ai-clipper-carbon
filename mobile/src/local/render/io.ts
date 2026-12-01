// The files the render port reads and writes beside its ffmpeg runs (ASS scripts, concat listings, a
// render's fonts folder, measurements, renamed parts), as plain filesystem paths, the paths ffmpeg
// is given. The app provides it over expo-file-system (stores/renderIo.ts); node's tests over
// node:fs. Kept apart so that the render modules stay native-free.

export interface RenderIo {
  readText(path: string): Promise<string>;
  readBytes(path: string): Promise<Uint8Array>;
  // Write a whole file, its folder made if need be.
  writeText(path: string, text: string): Promise<void>;
  writeBytes(path: string, bytes: Uint8Array): Promise<void>;
  exists(path: string): Promise<boolean>;
  // Remove a file or a folder and what it holds; nothing when it isn't there (missing_ok).
  remove(path: string): Promise<void>;
  // os.replace: move a file over another, replacing it.
  rename(from: string, to: string): Promise<void>;
  copy(from: string, to: string): Promise<void>;
  makeDir(path: string): Promise<void>;
  // The names in a folder; [] when it isn't there.
  list(path: string): Promise<string[]>;
  // A fresh folder for temporary files (tempfile.TemporaryDirectory), removed by the caller.
  tempDir(prefix: string): Promise<string>;
}

let provided: RenderIo | null = null;

export function provideRenderIo(io: RenderIo): void {
  provided = io;
}

export function renderIo(): RenderIo {
  if (!provided) throw new Error("The render's files aren't available");
  return provided;
}

// Path helpers, as pathlib's on POSIX paths.
export const joinPath = (...parts: string[]): string => parts.join("/").replace(/\/+/g, "/");
export const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
export const parentDir = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/"))) || "/";
export function stem(path: string): string {
  const name = baseName(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}
export function suffix(path: string): string {
  const name = baseName(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot) : "";
}
// Path.with_name
export const withName = (path: string, name: string): string => joinPath(parentDir(path), name);
