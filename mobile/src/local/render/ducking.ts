// Ducking (backend/app/ducking.py, docs/adr/0016): a Music Clip turned down by its depth, in dB,
// while speech is heard, in straight lines over the lead before a span and the release after it.

import type { Word } from "@/shared/api";

import type { DuckTuning } from "./config.ts";
import { pyRound } from "./py.ts";

export type Span = [number, number];

export function heardWords(words: Iterable<Word>, start: number, end: number, speed = 1.0): Word[] {
  const placed: Word[] = [];
  for (const word of words) {
    const on = start + word.start / speed;
    const off = start + word.end / speed;
    if (start <= (on + off) / 2 && (on + off) / 2 < end) {
      placed.push({ text: word.text, start: pyRound(Math.max(on, start), 3), end: pyRound(Math.min(off, end), 3) });
    }
  }
  return placed;
}

export function speechSpans(words: Iterable<Word>, tuning: DuckTuning): Span[] {
  const reach = Math.max(tuning.bridge_secs, tuning.lead_secs + tuning.release_secs);
  const spans: Span[] = [];
  // sorted() is stable, as Array.sort is.
  for (const word of [...words].sort((a, b) => a.start - b.start)) {
    const last = spans[spans.length - 1];
    if (last && word.start - last[1] < reach) spans[spans.length - 1] = [last[0], Math.max(last[1], word.end)];
    else spans.push([word.start, word.end]);
  }
  return spans;
}

export function touching(spans: readonly Span[], start: number, end: number, tuning: DuckTuning): Span[] {
  return spans.filter(([low, high]) => low - tuning.lead_secs < end && high + tuning.release_secs > start).map(([low, high]) => [low, high]);
}

export function duckedStretches(spans: readonly Span[], start: number, end: number, tuning: DuckTuning): Span[] {
  const stretches: Span[] = [];
  const sorted = [...spans].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (const [given, until] of sorted) {
    const low = pyRound(Math.max(start, given - tuning.lead_secs), 6);
    const high = pyRound(Math.min(end, until + tuning.release_secs), 6);
    if (low >= high) continue;
    const last = stretches[stretches.length - 1];
    if (last && low <= last[1]) stretches[stretches.length - 1] = [last[0], Math.max(last[1], high)];
    else stretches.push([low, high]);
  }
  return stretches;
}

export const duckGain = (depth: number): number => 10 ** (depth / 20);

export function duckAt(spans: readonly Span[], depth: number, time: number, tuning: DuckTuning): number {
  const low = duckGain(depth);
  let share = 1.0;
  for (const [start, end] of spans) {
    if (time < start) share = Math.min(share, 1 + (low - 1) * Math.max(0.0, (time - start + tuning.lead_secs) / tuning.lead_secs));
    else if (time <= end) share = low;
    else share = Math.min(share, low + (1 - low) * Math.min(1.0, (time - end) / tuning.release_secs));
  }
  return share;
}

export function duckSteps(spans: readonly Span[], depth: number, tuning: DuckTuning, start = 0.0): [number, number][] {
  const low = duckGain(depth);
  const points: [number, number][] = [];
  for (const [begin, end] of spans) {
    points.push(
      [begin - tuning.lead_secs - start, 1.0],
      [begin - start, low],
      [end - start, low],
      [end + tuning.release_secs - start, 1.0],
    );
  }
  return points;
}
