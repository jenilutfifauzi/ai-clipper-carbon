// Sampling Keyframes (backend/app/keyframes.py, docs/adr/0008): the value of a property's Keyframes
// at a time, eased between neighbours by a cubic-bezier; a keyed volume as straight lines.

import type { Ease, Keyframe } from "@/shared/api";

import { KEY_GAP_SECS, LINEAR } from "./candidateModel.ts";
import { pyRound } from "./py.ts";

export function valueAt(keys: readonly Keyframe[], time: number, constant: number): number {
  if (!keys.length) return constant;
  if (time <= keys[0].at) return keys[0].value;
  for (let i = 1; i < keys.length; i++) {
    const before = keys[i - 1];
    const key = keys[i];
    if (time <= key.at) {
      if (key.at <= before.at) return key.value;
      return before.value + (key.value - before.value) * eased(key.ease, (time - before.at) / (key.at - before.at));
    }
  }
  return keys[keys.length - 1].value;
}

const WINDOW_REACH = 1e-6;

export function rewindow(keys: readonly Keyframe[], start: number, end: number): Keyframe[] {
  const kept = keys.filter((key) => start - WINDOW_REACH <= key.at && key.at <= end + WINDOW_REACH);
  if (Math.abs(start) <= WINDOW_REACH && kept.length === keys.length) return [...keys];
  if (keys.some((key) => key.at < start - WINDOW_REACH) && !(kept.length && kept[0].at - start < KEY_GAP_SECS)) {
    kept.unshift({ at: start, value: valueAt(keys, start, 0), ease: LINEAR });
  }
  const after = keys.find((key) => key.at > end + WINDOW_REACH);
  if (after && !(kept.length && end - kept[kept.length - 1].at < KEY_GAP_SECS)) {
    kept.push({ at: end, value: valueAt(keys, end, 0), ease: after.ease });
  }
  const length = end - start;
  return kept.map((key) => ({ ...key, at: pyRound(Math.min(Math.max(key.at - start, 0.0), length), 6), value: pyRound(key.value, 6) }));
}

export const EASED_STEPS = 24;

export function linearSteps(keys: readonly Keyframe[], steps = EASED_STEPS): [number, number][] {
  const points: [number, number][] = [[keys[0].at, keys[0].value]];
  for (let i = 1; i < keys.length; i++) {
    const before = keys[i - 1];
    const key = keys[i];
    const linear = isLinear(key.ease) || key.at <= before.at;
    for (let step = 1; step < (linear ? 1 : steps); step++) {
      const time = before.at + ((key.at - before.at) * step) / steps;
      points.push([time, valueAt([before, key], time, key.value)]);
    }
    points.push([key.at, key.value]);
  }
  return points;
}

export function eased(ease: Ease, x: number): number {
  if (isLinear(ease)) return Math.min(Math.max(x, 0.0), 1.0);
  return bezierYAtX(ease[0], ease[1], ease[2], ease[3], x);
}

function isLinear(ease: Ease): boolean {
  return Math.abs(ease[0] - ease[1]) < 1e-6 && Math.abs(ease[2] - ease[3]) < 1e-6;
}

export function bezierYAtX(x1: number, y1: number, x2: number, y2: number, given: number): number {
  const x = Math.min(Math.max(given, 0.0), 1.0);
  let t = x;
  for (let i = 0; i < 8; i++) {
    const error = axis(x1, x2, t) - x;
    if (Math.abs(error) < 1e-7) return axis(y1, y2, t);
    const slope = slopeAt(x1, x2, t);
    if (Math.abs(slope) < 1e-9) break;
    t -= error / slope;
  }
  let low = 0.0;
  let high = 1.0;
  t = x;
  for (let i = 0; i < 32; i++) {
    const at = axis(x1, x2, t);
    if (Math.abs(at - x) < 1e-7) break;
    if (at > x) high = t;
    else low = t;
    t = (low + high) / 2;
  }
  return axis(y1, y2, t);
}

function axis(p1: number, p2: number, t: number): number {
  const u = 1 - t;
  return 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t;
}

function slopeAt(p1: number, p2: number, t: number): number {
  const u = 1 - t;
  return 3 * u * u * p1 + 6 * u * t * (p2 - p1) + 3 * t * t * (1 - p2);
}
