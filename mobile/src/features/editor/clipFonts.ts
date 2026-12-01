import * as Font from "expo-font";
import { Directory, File, Paths } from "expo-file-system";
import { useEffect, useSyncExternalStore } from "react";

import { mediaSource, type FontInfo } from "@/shared/api";
import { fontFamily } from "@/shared/fonts";

// The Faces the preview sets its text in, as the web registers each with the document as a FontFace
// (fonts.ts): here each file is fetched with the owner's token into the app's cache and loaded with
// expo-font under the same family name (`fontFamily(id)`), which react-native-svg's <Text> and the
// measuring <Text> then find. One that fails to load is left out: its text is set in the fallback.

const loaded = new Map<string, string>();
const loading = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();
let version = 0;

function changed() {
  version += 1;
  for (const listener of listeners) listener();
}

async function load(font: FontInfo): Promise<void> {
  const source = await mediaSource(font.url);
  // The local backend's file is loaded where it is.
  if (!/^https?:/i.test(source.uri)) {
    await Font.loadAsync({ [fontFamily(font.id)]: source.uri });
    loaded.set(font.id, font.url);
    return;
  }
  const folder = new Directory(Paths.cache, "clip-fonts");
  if (!folder.exists) folder.create({ intermediates: true, idempotent: true });
  // Named by its URL, which changes with its file.
  const name = `${font.id.replace(/[^\w-]/g, "_")}-${hash(font.url)}.ttf`;
  const target = new File(folder, name);
  const file = target.exists ? target : await File.downloadFileAsync(source.uri, target, { headers: source.headers, idempotent: true });
  await Font.loadAsync({ [fontFamily(font.id)]: file.uri });
  loaded.set(font.id, font.url);
}

function hash(text: string): string {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (Math.imul(31, h) + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** Whether Face `id` is loaded, so that text set in it is set in its own file. */
export const fontLoaded = (id: string | undefined) => !!id && loaded.has(id);

/**
 * Loads the Faces of `ids` (of `fonts`) that aren't yet, and draws again as each comes; answers
 * the number of loads so far, for a memo to depend on.
 */
export function useClipFonts(fonts: FontInfo[] | null, ids: (string | undefined)[]): number {
  const now = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => version,
  );
  const wanted = (fonts ?? []).filter((font) => ids.includes(font.id) && loaded.get(font.id) !== font.url);
  const key = wanted.map((font) => `${font.id}@${font.url}`).join(" ");
  useEffect(() => {
    for (const font of wanted) {
      const id = `${font.id}@${font.url}`;
      if (loading.has(id)) continue;
      loading.set(
        id,
        load(font).then(changed, () => {
          // Left to the fallback; tried again on the next asking.
          loading.delete(id);
        }),
      );
    }
    // `key` names what `wanted` holds.
  }, [key]);
  return now;
}
