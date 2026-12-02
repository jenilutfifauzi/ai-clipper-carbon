import type { CropPoint, Panel } from "@/shared/api";

/**
 * Where a panel's crop rests in a phone's preview. The render moves the crop along `path` as the face
 * moves; a phone, which lays its video out again at every move, holds it where it is for the longest:
 * the median x and y of the path, each point weighed by how long it lasts (the last one until `until`,
 * its Scene's end). So the face stays in the middle for most of the Scene, and a short move away
 * doesn't shift it.
 */
export function stillPoint(panel: Pick<Panel, "path">, until?: number): CropPoint | undefined {
  const path = panel.path;
  if (path.length < 2) return path[0];
  const held = path.map((point, index) => Math.max(0, (path[index + 1]?.at ?? until ?? point.at) - point.at));
  // A path that lasts no time at all (no end known, its points at one moment): each point counts the same.
  const weights = held.some((each) => each > 0) ? held : held.map(() => 1);
  return { at: path[0].at, x: median(path, weights, "x"), y: median(path, weights, "y") };
}

function median(path: CropPoint[], weights: number[], key: "x" | "y"): number {
  const order = path.map((point, index) => ({ value: point[key], weight: weights[index] })).sort((a, b) => a.value - b.value);
  const half = order.reduce((sum, each) => sum + each.weight, 0) / 2;
  let passed = 0;
  for (const each of order) {
    passed += each.weight;
    if (passed >= half) return each.value;
  }
  return order[order.length - 1].value;
}
