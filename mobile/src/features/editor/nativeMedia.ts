import { createVideoPlayer, type VideoPlayer, type VideoSource } from "expo-video";
import { useEffect, useRef, useState } from "react";

import { absoluteUrl, isOwnUrl, mediaSource } from "@/shared/api";
import { watchPlayer } from "@/ui/watchPlayer";

/**
 * The part of an HTMLMediaElement the web's preview modules use (playback.ts's decks, follow.ts,
 * PreviewMusic's volumes), over an expo-video player, so that those modules run unchanged on a phone:
 * the shared `Playback` drives these as it drives the web's <video> decks.
 *
 * What differs from a browser's element, and how it is made up for:
 * - Reading `currentTime` from expo-video blocks the JS thread on Android's main thread, and the
 *   playback reads it every frame. It is read from the player's `timeUpdate` events instead and run
 *   on between them by the clock at the rate, while the player plays.
 * - There is no `seeked` event: it fires a moment after a seek is asked for (SEEK_SETTLE_MS), the
 *   last of several close together, as a browser's fires once the last lands.
 * - `paused` is what was asked (play or pause), as a browser's is: a player stalled for data is not
 *   paused. `play` and `pause` fire as a browser fires them, after the call.
 * - The volume goes no louder than 1 (no Web Audio gain past it) and follows a curve only as often as
 *   the playback ticks.
 */
// Every player made and not yet released, and whether their sound is held silent (holdSound).
const live = new Set<NativeMedia>();
// How many players were made: each is named by it in the playback log.
let decks = 0;
let held = false;

/**
 * Every player's sound held silent (true) or heard again (false), as one: the phone's stand-in for
 * the web's master bus hold (masterBus.ts' holdBus), which a phone hasn't (no Web Audio). The take
 * flow holds it while a Take records, unless "Hear the Clip" is on. A player made meanwhile starts held.
 */
export function holdSound(silent: boolean) {
  held = silent;
  for (const media of live) media.player.muted = media.muted || held;
}

export class NativeMedia {
  readonly player: VideoPlayer;
  private listeners = new Map<string, Set<(event: { type: string; target: NativeMedia }) => void>>();
  // The position last known, in seconds, and when (performance.now()).
  private known = { time: 0, at: 0 };
  // Whether the player is running (it isn't while it waits for data): the clock runs on only then.
  private running = false;
  private asked = true;
  private rate = 1;
  private pitch = true;
  private silent = false;
  private loudness = 1;
  private seekTimer: ReturnType<typeof setTimeout> | null = null;
  private subscriptions: { remove: () => void }[] = [];
  // HTMLMediaElement.readyState: 0 until the source's first frame can be shown, 4 then.
  readyState = 0;

  constructor(player: VideoPlayer) {
    this.player = player;
    decks += 1;
    player.timeUpdateEventInterval = TIME_UPDATE_SECS;
    player.preservesPitch = true;
    live.add(this);
    if (held) player.muted = true;
    this.subscriptions = [
      { remove: watchPlayer(player, `deck${decks}`) },
      player.addListener("timeUpdate", ({ currentTime }) => {
        // A seek under way: the player may still report where it was.
        if (this.seekTimer) return;
        this.known = { time: currentTime, at: performance.now() };
      }),
      player.addListener("playingChange", ({ isPlaying }) => {
        this.known = { time: this.currentTime, at: performance.now() };
        this.running = isPlaying;
      }),
      player.addListener("statusChange", ({ status }) => {
        if (status === "readyToPlay" && this.readyState < 4) {
          this.readyState = 4;
          this.fire("loadedmetadata");
          this.fire("canplay");
        } else if (status === "error") {
          this.fire("error");
        }
      }),
      player.addListener("sourceChange", () => {
        this.readyState = 0;
      }),
      player.addListener("playToEnd", () => {
        this.known = { time: player.duration || this.currentTime, at: performance.now() };
        this.running = false;
        if (this.asked) return;
        this.asked = true;
        this.fire("pause");
        this.fire("ended");
      }),
    ];
  }

  get currentTime(): number {
    if (!this.running || this.asked || this.seekTimer) return this.known.time;
    return this.known.time + ((performance.now() - this.known.at) / 1000) * this.rate;
  }

  set currentTime(time: number) {
    this.known = { time, at: performance.now() };
    this.player.currentTime = time;
    if (this.seekTimer) clearTimeout(this.seekTimer);
    this.seekTimer = setTimeout(() => {
      this.seekTimer = null;
      this.known = { time: this.known.time, at: performance.now() };
      this.fire("seeked");
    }, SEEK_SETTLE_MS);
  }

  get paused(): boolean {
    return this.asked;
  }

  get duration(): number {
    return this.player.duration || 0;
  }

  get playbackRate(): number {
    return this.rate;
  }

  set playbackRate(rate: number) {
    if (rate === this.rate) return;
    this.known = { time: this.currentTime, at: performance.now() };
    this.rate = rate;
    this.player.playbackRate = rate;
  }

  get preservesPitch(): boolean {
    return this.pitch;
  }

  set preservesPitch(keep: boolean) {
    if (keep === this.pitch) return;
    this.pitch = keep;
    this.player.preservesPitch = keep;
  }

  get muted(): boolean {
    return this.silent;
  }

  set muted(muted: boolean) {
    if (muted === this.silent) return;
    this.silent = muted;
    this.player.muted = muted || held;
  }

  get volume(): number {
    return this.loudness;
  }

  set volume(volume: number) {
    // Small steps aren't worth a call across to the player on every tick.
    const next = Math.min(1, Math.max(0, volume));
    if (Math.abs(next - this.loudness) < 0.005 && !(next === 0 && this.loudness !== 0)) return;
    this.loudness = next;
    this.player.volume = next;
  }

  play(): Promise<void> {
    if (this.asked) {
      this.asked = false;
      this.known = { time: this.known.time, at: performance.now() };
      this.player.play();
      queueMicrotask(() => this.fire("play"));
    }
    return Promise.resolve();
  }

  pause(): void {
    if (this.asked) return;
    this.known = { time: this.currentTime, at: performance.now() };
    this.asked = true;
    this.player.pause();
    queueMicrotask(() => this.fire("pause"));
  }

  addEventListener(type: string, listener: (event: { type: string; target: NativeMedia }) => void) {
    let set = this.listeners.get(type);
    if (!set) this.listeners.set(type, (set = new Set()));
    set.add(listener);
  }

  removeEventListener(type: string, listener: (event: { type: string; target: NativeMedia }) => void) {
    this.listeners.get(type)?.delete(listener);
  }

  /** What the web's modules take it as. */
  get element(): HTMLVideoElement {
    return this as unknown as HTMLVideoElement;
  }

  release() {
    live.delete(this);
    if (this.seekTimer) clearTimeout(this.seekTimer);
    for (const subscription of this.subscriptions) subscription.remove();
    this.listeners.clear();
    try {
      this.player.release();
    } catch {
      // Released already.
    }
  }

  private fire(type: string) {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener({ type, target: this });
  }
}

// How often the player says where it is, in seconds.
const TIME_UPDATE_SECS = 0.25;
// How long after a seek is asked for its `seeked` fires.
const SEEK_SETTLE_MS = 140;

/**
 * A player's source for `url` (a server path or a full URL): absolute, with the owner's token when
 * the server serves it (the browser sends its session cookie; a phone sends the Bearer token), or the
 * local backend's file (mediaSource). Null until it is known, and for no URL.
 */
export function useMediaSource(url: string | null | undefined): VideoSource {
  const [source, setSource] = useState<VideoSource>(null);
  useEffect(() => {
    let current = true;
    if (!url) {
      setSource(null);
      return;
    }
    const uri = absoluteUrl(url);
    if (!isOwnUrl(uri)) {
      setSource({ uri, useCaching: false });
      return;
    }
    void mediaSource(uri).then(
      (own) => current && setSource(own),
      () => current && setSource(null),
    );
    return () => {
      current = false;
    };
  }, [url]);
  return source;
}

const NONE: NativeMedia[] = [];

const sourceKey = (source: VideoSource) => (source && typeof source === "object" ? (source.uri ?? "") : String(source ?? ""));

/**
 * `count` players of `source`, each wrapped as a NativeMedia (none until they are made, after the
 * first render): made afresh when `count` changes, each given the new source when it changes, and
 * released when they go. A player plays its sound whether or not a VideoView shows it (a song's has none).
 */
export function useNativeMedia(source: VideoSource, count: number): NativeMedia[] {
  const [media, setMedia] = useState<NativeMedia[]>([]);
  const loaded = useRef(new WeakMap<NativeMedia, string>());
  useEffect(() => {
    const made = Array.from({ length: count }, () => new NativeMedia(createVideoPlayer(null)));
    setMedia(made);
    return () => {
      for (const each of made) each.release();
    };
  }, [count]);

  useEffect(() => {
    const key = sourceKey(source);
    for (const each of media) {
      if (loaded.current.get(each) === key) continue;
      loaded.current.set(each, key);
      each.player.replace(source, true);
    }
  }, [media, source]);
  // While new players are made for a new count, none: the old ones are released once this render
  // commits, and no view may show a released player.
  return media.length === count ? media : NONE;
}

/** One player of `source`: a song's, an Overlay video's, a Segment's own. */
export function useOneMedia(source: VideoSource): NativeMedia | null {
  return useNativeMedia(source, 1)[0] ?? null;
}
