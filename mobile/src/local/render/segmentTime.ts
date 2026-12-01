// One mapping between Timeline time and Source time per Segment (backend/app/segment_time.py,
// docs/adr/0009). SegmentTime's properties and methods are functions here: `time.length` is
// `timeLength(time)`, `time.offset_of(x)` is `timeOffsetOf(time, x)`.

import { pyRound } from "./py.ts";

export interface SegmentTime {
  start: number;
  end: number;
  speed: number;
  reverse: boolean;
  hold: number | null;
}

export function segmentTimeOf(start: number, end: number, speed = 1.0, reverse = false, hold: number | null = null): SegmentTime {
  return { start, end, speed, reverse, hold };
}

export function timeLength(time: SegmentTime): number {
  if (time.hold !== null) return time.hold;
  return pyRound((time.end - time.start) / time.speed, 6);
}

export const timeSpan = (time: SegmentTime): number => time.end - time.start;

export function timeSourceAt(time: SegmentTime, offset: number): number {
  if (time.hold !== null) return time.start;
  if (time.reverse) return time.end - offset * time.speed;
  return time.start + offset * time.speed;
}

export function timeOffsetAt(time: SegmentTime, source: number): number {
  if (time.hold !== null) return 0.0;
  if (time.reverse) return (time.end - source) / time.speed;
  return (source - time.start) / time.speed;
}

export function timeOffsetOf(time: SegmentTime, into: number): number {
  if (time.hold !== null) return 0.0;
  if (time.reverse) return (time.end - time.start - into) / time.speed;
  return into / time.speed;
}

export function timePart(time: SegmentTime, begin: number, end: number): SegmentTime {
  if (time.hold !== null) return segmentTimeOf(time.start, time.start, 1.0, false, end - begin);
  const [first, last] = [timeSourceAt(time, begin), timeSourceAt(time, end)].sort((a, b) => a - b);
  return segmentTimeOf(first, last, time.speed, time.reverse);
}

interface Ranged {
  start: number;
  end: number;
  speed?: number;
  reverse?: boolean;
  hold?: number | null;
}

// How a Candidate's Segment plays (one saved without Speed, Reverse or hold: forwards at 1x).
export function segmentTime(segment: Ranged): SegmentTime {
  return segmentTimeOf(segment.start, segment.end, segment.speed ?? 1.0, segment.reverse ?? false, segment.hold ?? null);
}

export function overlayTime(offset: number, secs: number, speed = 1.0, reverse = false, video = Infinity, shown = Infinity): SegmentTime {
  const whole = Math.min(offset + secs * speed, video);
  if (shown >= secs) return segmentTimeOf(offset, whole, speed, reverse);
  const read = Math.max(0.0, shown) * speed;
  if (reverse) return segmentTimeOf(Math.max(offset, whole - read), whole, speed, true);
  return segmentTimeOf(offset, Math.min(whole, offset + read), speed);
}

export function transitionOverlap(secs: number, before: number, after: number): number {
  return pyRound(Math.min(secs, before / 2, after / 2), 3);
}

export function trackLength(times: SegmentTime[], joins: (number | null)[]): number {
  const lengths = times.map(timeLength);
  let total = 0;
  for (const length of lengths) total += length;
  for (let i = 0; i < Math.min(joins.length, lengths.length - 1); i++) {
    const secs = joins[i];
    if (secs !== null) total -= transitionOverlap(secs, lengths[i], lengths[i + 1]);
  }
  return pyRound(total, 3);
}
