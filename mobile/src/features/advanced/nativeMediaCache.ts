import { File } from "expo-file-system";
import type { ImageURISource } from "react-native";

import { HttpError, isLocalUrl, resolveLocalUrl } from "@/local/http";
import { authToken, isOwnUrl } from "@/shared/api";
import { peaksPyramid, type Peaks } from "@/shared/pages/job/advanced/timelineView";

// The phone's stand-in for frontend/src/pages/job/advanced/mediaCache.ts (the shared copy decodes
// Filmstrips with createImageBitmap and fetches without the owner's token, neither of which a phone
// has). Peaks chunks are fetched with the Bearer token, at most MAX_LOADS at a time, in the order
// asked for, dropped from the queue when no item wants them any more by the time a load is free, and
// kept for the session with their pyramids built once, as on the web. Filmstrip chunks are not
// fetched here: an <Image> loads (and Fresco caches) each one, from the source this gives it. A
// local:// URL (the local backend's) needs no token: it is the file the backend answers, read here.

const MAX_LOADS = 2;
// A chunk whose fetch failed (but not with a 404, which is for good) is asked for again after this.
const RETRY_MS = 5000;
// The most askers a queued chunk remembers: those that asked last.
const MAX_WANTED = 8;
// The owner's token is asked for again after this (Clerk keeps it fresh for a minute).
const TOKEN_MS = 30_000;

/** A Peaks chunk, as its pyramid (finest first), and when it arrived (to fade in). */
export interface PeaksChunk {
  levels: Peaks[];
  arrived: number;
}

type Load = { run: (signal: AbortSignal) => Promise<void>; wanted: (() => boolean)[]; controller?: AbortController };

export class NativeMediaCache {
  private peaksChunks = new Map<string, PeaksChunk>();
  private failed = new Map<string, number>();
  private queue = new Map<string, Load>();
  private loading = new Map<string, Load>();
  private listeners = new Set<() => void>();
  private generation = 0;
  private token: { value: string | null; at: number } | null = null;
  private asking: Promise<void> | null = null;
  // Each image's source, made with the token of when it was first asked for and kept, so that a tile
  // drawn again gets the same object and isn't loaded again as the token turns over.
  private sources = new Map<string, ImageURISource>();
  // The local:// images whose files are being looked up.
  private resolving = new Set<string>();

  /**
   * The source of the image at `url` (a Filmstrip chunk, a thumbnail), with the owner's token (or the
   * local backend's file); null until the token (or the file) is known, when every listener is told.
   */
  image(url: string): ImageURISource | null {
    const kept = this.sources.get(url);
    if (kept) return kept;
    if (isLocalUrl(url)) {
      this.resolve(url);
      return null;
    }
    const token = isOwnUrl(url) ? this.freshToken() : null;
    if (token === undefined) return null;
    const source = { uri: url, headers: token ? { Authorization: `Bearer ${token}` } : undefined };
    this.sources.set(url, source);
    return source;
  }

  /**
   * The Peaks chunk at `url`, or null while it isn't here; it is then asked for, and fetched when a
   * load is free if `wanted()` still says so.
   */
  peaks(url: string, wanted: () => boolean): PeaksChunk | null {
    const chunk = this.peaksChunks.get(url);
    if (chunk) return chunk;
    if ((this.failed.get(url) ?? -Infinity) > performance.now()) return null;
    const known = this.loading.get(url) ?? this.queue.get(url);
    if (known) known.wanted = [...known.wanted.slice(1 - MAX_WANTED), wanted];
    else {
      const generation = this.generation;
      this.queue.set(url, {
        wanted: [wanted],
        run: async (signal) => {
          const levels = peaksPyramid(readPeaks(await this.fetched(url, signal)));
          if (this.generation === generation) this.peaksChunks.set(url, { levels, arrived: performance.now() });
        },
      });
    }
    this.next();
    return null;
  }

  /** Calls `listener` whenever a chunk arrives (or the token does); returns what stops it. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** Forgets every chunk, cancels the fetches under way, and forgets what failed. */
  clear() {
    this.generation++;
    this.peaksChunks.clear();
    this.queue.clear();
    for (const load of this.loading.values()) load.controller?.abort();
    this.loading.clear();
    this.failed.clear();
    this.sources.clear();
  }

  // Look up the file of the local:// image at `url`, kept as its source once known; one that isn't
  // there is asked for again after RETRY_MS (a 404 for good).
  private resolve(url: string) {
    if (this.resolving.has(url) || (this.failed.get(url) ?? -Infinity) > performance.now()) return;
    this.resolving.add(url);
    const generation = this.generation;
    void resolveLocalUrl(url)
      .then(
        (uri) => {
          if (this.generation !== generation) return;
          this.sources.set(url, { uri });
          this.tell();
        },
        (error) => {
          if (this.generation === generation) this.failed.set(url, error instanceof HttpError && error.status === 404 ? Infinity : performance.now() + RETRY_MS);
        },
      )
      .finally(() => this.resolving.delete(url));
  }

  private tell() {
    for (const listener of this.listeners) listener();
  }

  // The token if it is fresh, else asked for again; undefined until the first answer.
  private freshToken(): string | null | undefined {
    const now = Date.now();
    if (!this.token || now - this.token.at > TOKEN_MS) {
      this.asking ??= authToken()
        .then(
          (value) => {
            const first = !this.token;
            this.token = { value, at: Date.now() };
            if (first) this.tell();
          },
          () => {
            this.token = { value: null, at: Date.now() };
          },
        )
        .finally(() => {
          this.asking = null;
        });
    }
    return this.token ? this.token.value : undefined;
  }

  private async fetched(url: string, signal: AbortSignal): Promise<ArrayBuffer> {
    if (isLocalUrl(url)) {
      const uri = await resolveLocalUrl(url).catch((error: unknown) => {
        throw error instanceof HttpError && error.status === 404 ? new Gone(url) : error;
      });
      return new File(uri).arrayBuffer();
    }
    const token = isOwnUrl(url) ? await authToken() : null;
    const answer = await fetch(url, { signal, headers: token ? { Authorization: `Bearer ${token}` } : undefined });
    if (answer.status === 404) throw new Gone(url);
    if (!answer.ok) throw new Error(`${answer.status} for ${url}`);
    return answer.arrayBuffer();
  }

  private next() {
    for (const [key, load] of this.queue) {
      if (this.loading.size >= MAX_LOADS) return;
      this.queue.delete(key);
      if (!load.wanted.some((wanted) => wanted())) continue;
      const controller = new AbortController();
      load.controller = controller;
      this.loading.set(key, load);
      load
        .run(controller.signal)
        .catch((error) => {
          if (!controller.signal.aborted) this.failed.set(key, error instanceof Gone ? Infinity : performance.now() + RETRY_MS);
        })
        .finally(() => {
          if (this.loading.get(key) === load) this.loading.delete(key);
          this.tell();
          this.next();
        });
    }
  }
}

// A chunk answered 404: there is none to show, for good.
class Gone extends Error {}

// A Peaks chunk as served (backend/app/derived.py), little-endian:
// [buckets_per_second u16][count u32][min i8 × count][max i8 × count].
function readPeaks(bytes: ArrayBuffer): Peaks {
  const header = new DataView(bytes, 0, 6);
  const count = header.getUint32(2, true);
  return { perSecond: header.getUint16(0, true), min: new Int8Array(bytes, 6, count), max: new Int8Array(bytes, 6 + count, count) };
}
