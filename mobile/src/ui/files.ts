import { File, Paths } from "expo-file-system";
// SDK 58 made the root module's old functions throw; the legacy entry point is the same API.
import * as MediaLibrary from "expo-media-library/legacy";
import * as Sharing from "expo-sharing";

import { mediaSource } from "@/shared/api";

import Gallery from "../../modules/gallery";

// What the web's downloads do, on a phone: a file the server serves is fetched with the owner's
// token into the app's cache (one the local backend keeps is copied there), then a video is saved to the gallery and any other file is handed to
// Android's share sheet (where "Save to Files" and the apps are).

async function fetchToCache(url: string, name: string): Promise<File> {
  const source = await mediaSource(url);
  const target = new File(Paths.cache, name);
  if (target.exists) target.delete();
  if (!/^https?:/i.test(source.uri)) {
    // `copy` answers when the file is copied: unawaited, the copy was still being written (a clip
    // of some size wasn't there yet) when it was saved to the gallery.
    await new File(source.uri).copy(target);
    return target;
  }
  return File.downloadFileAsync(source.uri, target, { headers: source.headers, idempotent: true });
}

// Download `url` as `name`. Answers what was done, for the notice.
export async function download(url: string, name: string): Promise<string> {
  const video = /\.(mp4|mov|m4v)$/i.test(name);
  if (video && Gallery.supported) {
    // A file the local backend keeps goes to the gallery from where it is, with no copy in between.
    const source = await mediaSource(url);
    if (!/^https?:/i.test(source.uri)) {
      await Gallery.saveVideoAsync(source.uri, name);
      return `Saved ${name} to the gallery`;
    }
  }
  const file = await fetchToCache(url, name);
  if (video) {
    // Android 10 and later: the app's own module, which needs no permission and says why it failed.
    if (Gallery.supported) {
      await Gallery.saveVideoAsync(file.uri, name);
      return `Saved ${name} to the gallery`;
    }
    const permission = await MediaLibrary.requestPermissionsAsync(true, ["video"]);
    if (permission.granted) {
      await MediaLibrary.saveToLibraryAsync(file.uri);
      return `Saved ${name} to the gallery`;
    }
  }
  await share(file.uri, name);
  return `Shared ${name}`;
}

// Hand `text` to the share sheet as a file named `name`, as the web's saveText downloads it.
export async function saveText(text: string, name: string, type: string): Promise<void> {
  const file = new File(Paths.cache, name);
  if (file.exists) file.delete();
  file.create();
  file.write(text);
  await share(file.uri, name, type);
}

async function share(uri: string, name: string, mimeType?: string): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) throw new Error("Sharing isn't available on this phone.");
  await Sharing.shareAsync(uri, { dialogTitle: name, mimeType });
}
