// The local backend's data directory: the server's `data_dir`, laid out as backend/app's stores lay
// it out (jobs/{id}/job.json, media/media.json, …), in the app's documents. JSON documents are read
// and written whole, as FileDocuments does (backend/app/documents.py), atomically by a rename.

import { Directory, File, Paths } from "expo-file-system";

export const DATA = new Directory(Paths.document, "ai-clipper");

export function dataDir(...parts: string[]): Directory {
  return new Directory(DATA, ...parts);
}

export function dataFile(...parts: string[]): File {
  return new File(DATA, ...parts);
}

export function ensureDir(directory: Directory): Directory {
  if (!directory.exists) directory.create({ intermediates: true, idempotent: true });
  return directory;
}

// A JSON document's value, or `undefined` when there is none.
export function readJson<T>(file: File): T | undefined {
  if (!file.exists) return undefined;
  const text = file.textSync();
  return text ? (JSON.parse(text) as T) : undefined;
}

// Write `value` as the document, replacing it whole: a partial write never stands as the document.
export function writeJson(file: File, value: unknown): void {
  ensureDir(file.parentDirectory);
  const temporary = new File(file.parentDirectory, `.${file.name}.tmp`);
  if (temporary.exists) temporary.delete();
  temporary.create();
  temporary.writeSync(JSON.stringify(value));
  if (file.exists) file.delete();
  temporary.moveSync(file);
}

export function removeFile(file: File): boolean {
  if (!file.exists) return false;
  file.delete();
  return true;
}

export function removeDir(directory: Directory): void {
  if (directory.exists) directory.delete();
}

// The value of every `name` document one folder below `directory`, by folder (read_named).
export function readNamed<T>(directory: Directory, name: string): Map<string, T> {
  const found = new Map<string, T>();
  if (!directory.exists) return found;
  for (const entry of directory.list()) {
    if (!(entry instanceof Directory)) continue;
    const value = readJson<T>(new File(entry, name));
    if (value !== undefined) found.set(entry.name, value);
  }
  return found;
}

// A new id as the backend makes them: uuid4().hex, cut to `length`.
export function newHexId(length = 32): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, length);
}

export function nowIso(): string {
  return new Date().toISOString();
}
