// What a phone does with a Blob the API answers with (a sample's sound, a Compare render's PNG), where
// the browser makes an object URL: React Native can't make one, nor a Blob from bytes, so a Blob is
// read as base64 (FileReader works on a fetched Blob) and either shown as a data: URL or written to a
// file in the app's cache, which a player or the share sheet takes.
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";

/** `blob` as a data: URL ("data:image/png;base64,…"). */
export function blobDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => (typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("The file couldn't be read.")));
    reader.onerror = () => reject(new Error("The file couldn't be read."));
    reader.readAsDataURL(blob);
  });
}

/** `blob` written to the app's cache as `name`: the file's URI. */
export async function blobFile(blob: Blob, name: string): Promise<File> {
  const url = await blobDataUrl(blob);
  const file = new File(Paths.cache, name);
  if (file.exists) file.delete();
  file.create();
  file.writeSync(url.slice(url.indexOf(",") + 1), { encoding: "base64" });
  return file;
}

/** `bytes` written to the app's cache as `name`. */
export function bytesFile(bytes: Uint8Array, name: string): File {
  const file = new File(Paths.cache, name);
  if (file.exists) file.delete();
  file.create();
  file.writeSync(bytes);
  return file;
}

/** `file` handed to Android's share sheet (where "Save to Files" and the apps are), as `name`. */
export async function shareFile(file: File, name: string, mimeType?: string): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) throw new Error("Sharing isn't available on this phone.");
  await Sharing.shareAsync(file.uri, { dialogTitle: name, mimeType });
}
