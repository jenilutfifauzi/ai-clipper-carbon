// Ported from frontend/src/pages/job/editor/ScenesTrack.tsx (keep in step with the web): its pure
// exports, here so that the copied modules' `./ScenesTrack` imports hold. The track and the Layout
// picker are drawn by features/editor/ScenesTrack.tsx, which re-exports these.
import type { LayoutOverride, RenderPlan } from "../../../api";
import { playedSourceAt, sourceAt } from "./segmentTime";

/**
 * Where `time` (seconds into the Clip) of the plan's Scene `scene` is on the Source's timeline: in
 * a Clip of one range, from its start; in a cut one, from the start of the Segment the Scene is in
 * (docs/adr/0002-segments-and-timeline-time.md). Null in a Media Library video's Segment, which has
 * no Source time (and no Layout Overrides).
 */
export function sourceTime(plan: RenderPlan, scene: number, time: number): number | null {
  if (!plan.segments.length) return sourceAt(plan, time);
  const segment = plan.segments[segmentOfScene(plan, scene)];
  return segment.media ? null : playedSourceAt(segment, time);
}

/** The plan's Segment that its Scene `scene` is one of: the first of a Clip of one range. */
export function segmentOfScene(plan: RenderPlan, scene: number): number {
  let first = 0;
  for (const [index, segment] of plan.segments.entries()) {
    first += segment.scenes;
    if (scene < first) return index;
  }
  return Math.max(plan.segments.length - 1, 0);
}

/** The first of the plan's Scenes that are its Segment `segment`'s. */
export const firstSceneOf = (plan: RenderPlan, segment: number): number =>
  plan.segments.slice(0, segment).reduce((count, other) => count + other.scenes, 0);

/**
 * The plan's Scene at `time`: of the Segment `segment` (the one playing), when the Clip is cut, so
 * that where a Transition overlaps two Segments the one playing shows.
 */
export function sceneAt(plan: RenderPlan, time: number, segment = 0): number {
  if (plan.segments.length) {
    const first = firstSceneOf(plan, segment);
    const count = plan.segments[segment]?.scenes ?? 1;
    for (let i = first; i < first + count - 1; i++) if (time < plan.scenes[i].end) return i;
    return Math.min(first + count - 1, plan.scenes.length - 1);
  }
  const index = plan.scenes.findIndex((scene) => time < scene.end);
  return index === -1 ? plan.scenes.length - 1 : index;
}

// The override of the plan's Scene `index`, as the planner finds it: the last one whose time (on
// the Source's timeline) is in it.
export function sceneOverride(overrides: LayoutOverride[], plan: RenderPlan, index: number) {
  const scene = plan.scenes[index];
  const start = sourceTime(plan, index, scene.start);
  const end = sourceTime(plan, index, scene.end);
  if (start === null || end === null) return null;
  return overrides.filter((o) => o.at >= start && o.at < end).at(-1) ?? null;
}
