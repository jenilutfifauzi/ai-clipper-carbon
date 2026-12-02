import * as Font from "expo-font";
import { Directory, File, Paths } from "expo-file-system";
import { useEffect, useSyncExternalStore } from "react";

import { mediaSource, type FontInfo } from "@/shared/api";
import { fontFamily } from "@/shared/fonts";
import { logError } from "@/ui/playbackLog";

// The Faces the preview sets its text in, as the web registers each with the document as a FontFace
// (fonts.ts): here each file is fetched with the owner's token into the app's cache and loaded with
// expo-font under the same family name (`fontFamily(id)`), which react-native-svg's <Text> and the
// measuring <Text> then find. One that fails to load is left out: its text is set in the fallback.
//
// The Faces loaded are kept as a value that is replaced, never changed, and read through a hook
// (useClipFonts, useLoadedFaces): the React Compiler keeps what a component worked out until what it
// read through its props and hooks changes, so a Face looked up in a table changed in place would
// stay "not loaded" for as long as the component lives.

/** The Faces loaded: each one's id, with the URL of the file it was loaded from. */
export type LoadedFaces = ReadonlyMap<string, string>;

let loaded: LoadedFaces = new Map();
const loading = new Map<string, Promise<void>>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function nowLoaded(font: FontInfo) {
  loaded = new Map(loaded).set(font.id, font.url);
  for (const listener of listeners) listener();
}

async function load(font: FontInfo): Promise<void> {
  const source = await mediaSource(font.url);
  // The local backend's file is loaded where it is.
  if (!/^https?:/i.test(source.uri)) {
    await Font.loadAsync({ [fontFamily(font.id)]: source.uri });
    return;
  }
  const folder = new Directory(Paths.cache, "clip-fonts");
  if (!folder.exists) folder.create({ intermediates: true, idempotent: true });
  // Named by its URL, which changes with its file.
  const name = `${font.id.replace(/[^\w-]/g, "_")}-${hash(font.url)}.ttf`;
  const target = new File(folder, name);
  const file = target.exists ? target : await File.downloadFileAsync(source.uri, target, { headers: source.headers, idempotent: true });
  await Font.loadAsync({ [fontFamily(font.id)]: file.uri });
}

function hash(text: string): string {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (Math.imul(31, h) + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/** The Faces loaded; draws again as each comes. */
export function useLoadedFaces(): LoadedFaces {
  return useSyncExternalStore(subscribe, () => loaded);
}

/** The family text set in `font` is drawn and measured in: null until its file is among `faces` (the system's font). */
export const familyIn = (faces: LoadedFaces, font: FontInfo | undefined): string | null => (font && faces.has(font.id) ? fontFamily(font.id) : null);

/** Loads the Faces of `ids` (of `fonts`) that aren't yet, and draws again as each comes; answers the Faces loaded. */
export function useClipFonts(fonts: FontInfo[] | null, ids: (string | undefined)[]): LoadedFaces {
  const faces = useLoadedFaces();
  const wanted = (fonts ?? []).filter((font) => ids.includes(font.id) && faces.get(font.id) !== font.url);
  const key = wanted.map((font) => `${font.id}@${font.url}`).join(" ");
  useEffect(() => {
    for (const font of wanted) {
      const id = `${font.id}@${font.url}`;
      if (loading.has(id)) continue;
      loading.set(
        id,
        load(font).then(
          () => nowLoaded(font),
          (error) => {
            // Left to the fallback; tried again on the next asking.
            logError(`font ${font.id}`, error);
            loading.delete(id);
          },
        ),
      );
    }
    // `key` names what `wanted` holds.
  }, [key]);
  return faces;
}
