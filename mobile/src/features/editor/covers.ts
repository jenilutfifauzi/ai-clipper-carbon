import type { Picture } from "@/shared/api";

/**
 * Whether a Scene's one picture (a Manual Scene's, a video's) covers the frame, hiding its Background
 * and the Behind Overlays: opaque, unturned and unkeyed, and over the whole frame, as the render's
 * `_covers` (PreviewOverlays.tsx's coversFrame).
 */
export function coversFrame(picture: Picture | null | undefined, frame: { width: number; height: number }): boolean {
  if (!picture || picture.opacity < 1 || picture.rotation % 360 || Object.keys(picture.motion ?? {}).length) return false;
  const [x, y] = picture.centre;
  const reach = 0.5;
  return (
    x - picture.width / 2 <= reach &&
    y - picture.height / 2 <= reach &&
    x + picture.width / 2 >= frame.width - reach &&
    y + picture.height / 2 >= frame.height - reach
  );
}
