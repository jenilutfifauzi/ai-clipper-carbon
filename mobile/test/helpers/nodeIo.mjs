// The render port's files (src/local/render/io.ts) over node:fs, for the tests.
import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const nodeIo = {
  readText: (path) => readFile(path, "utf8"),
  readBytes: async (path) => new Uint8Array(await readFile(path)),
  writeText: async (path, text) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, text, "utf8");
  },
  writeBytes: async (path, bytes) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
  },
  exists: (path) => stat(path).then(() => true, () => false),
  remove: (path) => rm(path, { recursive: true, force: true }),
  rename: (from, to) => rename(from, to),
  copy: (from, to) => cp(from, to, { recursive: true }),
  makeDir: async (path) => void (await mkdir(path, { recursive: true })),
  list: (path) => readdir(path).catch(() => []),
  tempDir: (prefix) => mkdtemp(join(tmpdir(), prefix)),
};
