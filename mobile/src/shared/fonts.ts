// Ported from frontend/src/fonts.ts (keep in step with the web). The phone's difference: a Face is
// registered (its file fetched with the owner's token into the cache, then loaded with expo-font
// under its id's family) when something first draws in it, not every Face before the list is given.
import { Directory, File, Paths } from "expo-file-system";
import * as Font from "expo-font";
import { useEffect, useState } from "react";

import { api, mediaSource, type NativeFile, type FontImported, type FontInfo } from "./api";
import { listStore } from "./listStore";

// Each Face's registration under way or done, by its file's URL (which changes with the file): true once it is loaded.
const registering = new Map<string, Promise<boolean>>();

// The Faces, as listed.
const faces = listStore(() => api.listFonts());

/**
 * The Faces, bundled and imported, each registered (registerFace) under its id's family when it is
 * first drawn, so that the preview sets text in the same files libass does. Loaded once; a failure is
 * retried next time.
 */
export const loadFonts = faces.load;

/** The Faces listed again, as after an import here or elsewhere: every `useFonts` gets them. */
export const reloadFonts = faces.reload;

/** Import a font file (TTF, OTF or TTC) for every Job, then list the Faces again. */
export async function importFont(file: NativeFile): Promise<FontImported> {
  const imported = await api.importFont(file);
  await reloadFonts().catch(() => {});
  return imported;
}

/** The Faces, null until they are loaded; listed again whenever they change. */
export const useFonts = (): FontInfo[] | null => faces.useList();

/**
 * A Face's file registered under its id's family (`fontFamily`): true once it can be drawn in. One that
 * fails to load answers false, and is tried again next time; text is then set in the system's font.
 */
export function registerFace(font: FontInfo): Promise<boolean> {
  const family = fontFamily(font.id);
  if (Font.isLoaded(family)) return Promise.resolve(true);
  let done = registering.get(font.url);
  if (!done) {
    done = loadFace(font, family).catch(() => {
      registering.delete(font.url);
      return false;
    });
    registering.set(font.url, done);
  }
  return done;
}

// Fetched into the cache folder and named as features/editor/clipFonts.ts names it (by its URL, which
// changes with its file), so that the preview's loading and this find the same file.
async function loadFace(font: FontInfo, family: string): Promise<boolean> {
  const source = await mediaSource(font.url);
  // The local backend's file is loaded where it is.
  if (!/^https?:/i.test(source.uri)) {
    await Font.loadAsync({ [family]: source.uri });
    return true;
  }
  const folder = new Directory(Paths.cache, "clip-fonts");
  if (!folder.exists) folder.create({ intermediates: true, idempotent: true });
  const target = new File(folder, `${font.id.replace(/[^\w-]/g, "_")}-${hash(font.url)}.ttf`);
  if (!target.exists) {
    await File.downloadFileAsync(source.uri, target, { headers: source.headers, idempotent: true });
  }
  await Font.loadAsync({ [family]: target.uri });
  return true;
}

function hash(text: string): string {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (Math.imul(31, h) + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

/**
 * The family to set text in `font` with: its own once it is registered (registerFace, started here),
 * undefined (the system's font) until then.
 */
export function useFontFamily(font: FontInfo | null | undefined): string | undefined {
  const family = font ? fontFamily(font.id) : undefined;
  const [ready, setReady] = useState(() => !!family && Font.isLoaded(family));
  useEffect(() => {
    if (!font) return setReady(false);
    let current = true;
    setReady(Font.isLoaded(fontFamily(font.id)));
    void registerFace(font).then((loaded) => current && setReady(loaded));
    return () => {
      current = false;
    };
  }, [font]);
  return ready ? family : undefined;
}

// The CSS font-family a Face is registered under.
export const fontFamily = (id: string) => `clip-${id}`;

// The CSS font size that sets `font` as libass does at `size`: libass makes the Windows ascent plus
// descent the size, a browser the em.
export const cssFontSize = (font: FontInfo, size: number) => (size * font.em) / font.units;
