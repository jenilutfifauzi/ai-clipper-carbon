// The pure part of frontend/src/pages/job/advanced/MainTrack.tsx, for the modules that import it (keep in step).
import type { ClipSegment } from "../../../api";
import type { PlayedSegment } from "../editor/playback";
import { rangeOf, segmentLength, sourceAt, type SegmentRange } from "../editor/segmentTime";

// The shortest a Segment plays on the Timeline.
export const SEGMENT_MIN_SECS = 0.3;
// The shortest a video's Segment plays on the Timeline (MIN_MEDIA_SECS in backend/app/review.py).
export const MEDIA_MIN_SECS = 0.1;

/**
 * The Main Track's Segments after a drag of Segment `id` from `origin` (the Segments when the drag
 * began), given how the track was drawn then (`shown`: each Segment's span on the Timeline, cut short
 * where a Transition into the next starts) and planned (`planned`: each Segment's whole span and its
 * range of the Source or its video, snapped to Words). Moved, it takes the place its middle is
 * dragged to. Its start or end trimmed, its planned edge moves as far as the drawn one did, times its
 * Speed in its file (within its file's `lengthOf`, and for one of the Source within the `longest`
 * clip of it), at least SEGMENT_MIN_SECS on the Timeline; the Segments after it close up behind it.
 * In Reverse its left edge is its range's end, and its right edge its start (ADR 0009).
 */
export function draggedSegments(
  origin: ClipSegment[],
  id: string,
  change: { start: number; end: number; edge: "move" | "start" | "end" },
  lengthOf: (segment: ClipSegment) => number,
  shown: PlayedSegment[],
  planned: PlayedSegment[],
  longest = Infinity,
): ClipSegment[] {
  const index = origin.findIndex((segment) => segment.id === id);
  const segment = origin[index];
  const drawn = shown[index];
  const whole = planned[index];
  if (!drawn || !whole) return origin;
  if (change.edge === "move") {
    const middle = change.start + (drawn.end - drawn.start) / 2;
    const place = shown.filter((other, i) => i !== index && other.start + (other.end - other.start) / 2 < middle).length;
    const others = origin.filter((other) => other.id !== id);
    return [...others.slice(0, place), segment, ...others.slice(place)];
  }
  // Where the dragged edge now is, in its file.
  const range = rangeOf(whole);
  // A Freeze frame's edges change its hold.
  if (segment.hold != null) return origin.map((other) => (other.id === id ? { ...segment, hold: draggedHold(change, drawn, range, shown, longest) } : other));
  // The least and the most of its file it can show.
  const least = SEGMENT_MIN_SECS * (range.speed ?? 1);
  const most = segment.media ? Infinity : longest;
  // What its file shows at the dragged edge now; in Reverse, its left edge shows its range's end and
  // its right edge its start.
  const there = sourceAt(range, change.edge === "start" ? change.start - drawn.start : segmentLength(range) + change.end - drawn.end);
  const next =
    (change.edge === "start") !== !!segment.reverse
      ? { ...segment, start: round(Math.min(Math.max(there, 0, range.end - most), range.end - least)), end: range.end }
      : { ...segment, start: range.start, end: round(Math.max(Math.min(there, lengthOf(segment), range.start + most), range.start + least)) };
  return origin.map((other) => (other.id === id ? next : other));
}

const round = (seconds: number) => Math.round(seconds * 1000) / 1000;

// A Freeze frame's hold once either edge is dragged (the frame stays): longer by as much as the edge
// went out, at least MEDIA_MIN_SECS, and no longer than keeps the Main Track (as `shown`) within the
// `longest` clip.
function draggedHold(
  change: { start: number; end: number; edge: "move" | "start" | "end" },
  drawn: PlayedSegment,
  held: SegmentRange,
  shown: PlayedSegment[],
  longest: number,
): number {
  const was = segmentLength(held);
  const by = change.edge === "start" ? drawn.start - change.start : change.end - drawn.end;
  const most = longest - ((shown.at(-1)?.end ?? was) - was);
  return round(Math.max(Math.min(was + by, most), MEDIA_MIN_SECS));
}
