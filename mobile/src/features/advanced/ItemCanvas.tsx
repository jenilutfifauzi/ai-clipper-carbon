import { useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { Image, View, type StyleProp, type ViewStyle } from "react-native";
import Svg, { Path, Rect } from "react-native-svg";

import type { Retiming } from "@/shared/api";
import type { TimelineView } from "@/shared/pages/job/advanced/AdvancedTimeline";
import { offsetAt, playingFrom, sourceAt } from "@/shared/pages/job/editor/segmentTime";
import { canvasWindow, CHUNK_SECS, chunksAcross, filmstripTiles, peaksExtremes, peaksLevel, tileWidth, type Span } from "@/shared/pages/job/advanced/timelineView";
import type { NativeMediaCache } from "./nativeMediaCache";

// Ported from frontend/src/pages/job/advanced/ItemCanvas.tsx, filmstrip.ts and waveform.ts. A phone
// has no <canvas>: an item's layers are drawn as views over the same windowed stretch, a Filmstrip as
// <Image> tiles (each a crop of its chunk's strip) and a Waveform as an SVG path, from the same pure
// maths (timelineView.ts). A Waveform's bars are a dp wide, not a device pixel, and chunks don't fade
// in (an <Image>'s own short fade aside).

/** What a layer of an item's canvas is given to draw with: all in dp from the item's left edge. */
export interface CanvasArea {
  // The stretch of the item the canvas covers, and its part on screen (empty when it is off screen);
  // the item's width, and the canvas's height.
  span: Span;
  view: Span;
  width: number;
  height: number;
  // Device pixels to a dp (1: the phone's layers draw in dp), and the Timeline's dp a second.
  dpr: number;
  pps: number;
  // What the cache is told about whether a chunk at `url` is still wanted when its turn comes: as
  // long as this canvas's last drawing asked for it.
  want: (url: string) => () => boolean;
}

/** A layer of an item's canvas, such as its Filmstrip: what it draws, placed in the item's dp. */
export type Layer = (area: CanvasArea) => ReactNode;

/**
 * An item's canvas on the Timeline, windowed: it covers the item's visible part and half a viewport
 * on each side, and its `layers` draw on it in turn. It is drawn again when the Timeline scrolls past
 * what it covers, zooms, the item changes (a render), or a chunk arrives in `cache`. It sits in the
 * item, from `left` (in the Timeline's dp from 0 s), `width` dp wide.
 */
export function ItemCanvas({
  view,
  cache,
  left,
  width,
  pps,
  layers,
  style,
}: {
  view: TimelineView;
  cache: NativeMediaCache;
  left: number;
  width: number;
  pps: number;
  layers: Layer[];
  style?: StyleProp<ViewStyle>;
}) {
  const [height, setHeight] = useState(0);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const drawn = useRef<Span | null>(null);
  const item = useRef({ left, width });
  item.current = { left, width };
  // The chunks the last drawing asked for, while this canvas is here.
  const asked = useRef(new Set<string>());
  const live = useRef(true);

  useEffect(() => {
    live.current = true;
    // Drawn again only once the visible part of the item is no longer within what is drawn.
    const scrolled = () => {
      const { left, width } = item.current;
      const visible = view.visible();
      const from = Math.max(left, visible.left) - left;
      const to = Math.min(left + width, visible.right) - left;
      const span = drawn.current;
      if (to <= from) {
        if (span) redraw();
        return;
      }
      if (!span || span.left > from + 0.5 || span.right < to - 0.5) redraw();
    };
    const stopView = view.subscribe(scrolled);
    const stopCache = cache.subscribe(redraw);
    return () => {
      live.current = false;
      stopView();
      stopCache();
    };
  }, [view, cache]);

  const visible = view.visible();
  const span = canvasWindow({ left, width }, visible, 1);
  drawn.current = span;
  const wanted = new Set<string>();
  asked.current = wanted;
  let shown: ReactNode = null;
  if (span && height > 0) {
    const area: CanvasArea = {
      span,
      view: { left: visible.left - left, right: visible.right - left },
      width,
      height,
      dpr: 1,
      pps,
      want: (url) => {
        wanted.add(url);
        return () => live.current && asked.current.has(url);
      },
    };
    shown = layers.map((layer, i) => (
      <View key={i} pointerEvents="none" style={{ position: "absolute", top: 0, bottom: 0, left: -span.left, width }}>
        {layer(area)}
      </View>
    ));
  }

  return (
    <View
      pointerEvents="none"
      onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
      style={[{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0 }, style]}
    >
      {span ? (
        <View style={{ position: "absolute", top: 0, bottom: 0, left: span.left, width: span.right - span.left, overflow: "hidden" }}>{shown}</View>
      ) : null}
    </View>
  );
}

/**
 * An item's Filmstrip, as a layer of its canvas: tiles a frame wide at the canvas's height, each with
 * the frame under its middle, from the chunks at `url(start)`, each chunk an image of its frames side
 * by side (one for each whole second of the media). A tile whose chunk isn't here yet is left clear,
 * for what is under the canvas (a media item's thumbnail) to show. `mediaStart` is the media's time at
 * the item's left edge, played at `speed` (a Segment's Speed), backwards in `reverse`; `media` is the
 * video's length and size.
 */
export function filmstripLayer({
  cache,
  url,
  mediaStart,
  speed,
  reverse,
  media,
}: {
  cache: NativeMediaCache;
  url: (start: number) => string;
  mediaStart: number;
  media: { duration: number; width: number; height: number };
} & Pick<Retiming, "speed" | "reverse">): Layer {
  return ({ span, view, width, height, pps }) => {
    const tile = tileWidth(height, media.width, media.height);
    const frames = Math.ceil(media.duration);
    const tiles = filmstripTiles({ width, mediaStart, speed, reverse, frames, tile, pps, view, span });
    return tiles.map(({ left, frame }) => {
      const start = Math.floor(frame / CHUNK_SECS) * CHUNK_SECS;
      const source = cache.image(url(start));
      if (!source) return null;
      const inChunk = Math.min(CHUNK_SECS, frames - start);
      return (
        <View key={left} style={{ position: "absolute", top: 0, left, width: tile, height, overflow: "hidden" }}>
          <Image
            source={source}
            fadeDuration={150}
            resizeMode="stretch"
            style={{ position: "absolute", top: 0, left: -(frame - start) * tile, width: inChunk * tile, height }}
          />
        </View>
      );
    });
  };
}

/**
 * A media item's still, tiled along it at the canvas's height (the web's repeated background), under
 * its Filmstrip until that arrives.
 */
export function stillLayer({ cache, url, aspect }: { cache: NativeMediaCache; url: string; aspect: number }): Layer {
  return ({ span, width, height }) => {
    const source = cache.image(url);
    if (!source) return null;
    const tile = Math.max(height * aspect, 8);
    const tiles = [];
    for (let left = Math.floor(Math.max(span.left, 0) / tile) * tile; left < Math.min(span.right, width); left += tile) tiles.push(left);
    return tiles.map((left) => <Image key={left} source={source} resizeMode="cover" style={{ position: "absolute", top: 0, left, width: tile, height }} />);
  };
}

// Under a Waveform drawn as a band, so that it reads over the frames.
const BAND_BACKDROP = "rgba(0,0,0,0.45)";
// A Muted item's Waveform, drawn flat: this dimmed, a line this thick (dp).
const MUTED_ALPHA = 0.4;
const MUTED_LINE = 1;

/**
 * An item's Waveform, as a layer of its canvas: a bar for each dp column, from the lowest to the
 * highest of the sound under it, about the middle of the canvas or of its bottom `band` dp (over a
 * dark backdrop), scaled by `gain(time)` (`time` in seconds into the item) and clipped there. Its
 * Peaks are the chunks at `url(start)` in `cache`; a stretch whose chunk isn't here yet is left
 * clear. `mediaStart` is the media's time at the item's left edge, played at `speed`, backwards in
 * `reverse` (its Waveform mirrored), and `duration` the media's length. A `muted` item's is drawn
 * flat and dimmed: a line along the middle, where its Peaks have arrived.
 */
export function waveformLayer({
  cache,
  url,
  mediaStart,
  speed,
  reverse,
  duration,
  gain,
  color,
  band,
  muted = false,
}: {
  cache: NativeMediaCache;
  url: (start: number) => string;
  mediaStart: number;
  duration: number;
  gain: (time: number) => number;
  color: string;
  band?: number;
  muted?: boolean;
} & Pick<Retiming, "speed" | "reverse">): Layer {
  return ({ span, width, height, dpr, pps, want }) => {
    const tall = Math.min(band ?? height, height);
    const middle = height - tall / 2;
    const column = 1 / dpr;
    const media = playingFrom(mediaStart, speed, reverse);
    const backdrops: { x: number; width: number }[] = [];
    let bars = "";
    for (const start of chunksAcross({ mediaStart, speed, reverse, pps, width, span, duration })) {
      const chunk = cache.peaks(url(start), want(url(start)));
      if (!chunk) continue;
      const level = peaksLevel(chunk.levels, pps, dpr);
      // The columns (counted from the canvas's left) that start in this chunk, on the item: in
      // Reverse its end is to the left of its start.
      const [from, to] = [offsetAt(media, start), offsetAt(media, Math.min(start + CHUNK_SECS, duration))];
      const left = Math.max(span.left, 0, Math.min(from, to) * pps);
      const right = Math.min(span.right, width, Math.max(from, to) * pps);
      const first = Math.ceil((left - span.left) * dpr - 1e-6);
      const last = Math.ceil((right - span.left) * dpr - 1e-6);
      if (last <= first) continue;
      // In the Svg's own dp, which covers the canvas's span.
      backdrops.push({ x: first * column, width: (last - first) * column });
      if (muted) continue;
      for (let i = first; i < last; i++) {
        const x = span.left + i * column;
        const [a, b] = [sourceAt(media, x / pps) - start, sourceAt(media, (x + column) / pps) - start];
        const [low, high] = peaksExtremes(level, Math.min(a, b), Math.max(a, b));
        const scale = (gain((x + column / 2) / pps) * tall) / 2;
        const top = Math.min(high * scale, tall / 2);
        const bottom = Math.min(-low * scale, tall / 2);
        if (top + bottom > 0) bars += `M${(i * column).toFixed(2)} ${(middle - top).toFixed(2)}h${column}v${Math.max(top + bottom, column).toFixed(2)}h${-column}z`;
      }
    }
    if (!backdrops.length) return null;
    return (
      <Svg width={span.right - span.left} height={height} style={{ position: "absolute", top: 0, left: span.left }}>
        {band ? backdrops.map((stretch) => <Rect key={`b${stretch.x}`} x={stretch.x} y={height - tall} width={stretch.width} height={tall} fill={BAND_BACKDROP} />) : null}
        {muted
          ? backdrops.map((stretch) => (
              <Rect key={`m${stretch.x}`} x={stretch.x} y={middle - MUTED_LINE / 2} width={stretch.width} height={MUTED_LINE} fill={color} opacity={MUTED_ALPHA} />
            ))
          : bars && <Path d={bars} fill={color} />}
      </Svg>
    );
  };
}
