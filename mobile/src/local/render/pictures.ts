// The geometry of a picture cut by its Crop and placed by its Transform (backend/app/pictures.py):
// the pixels it keeps, its fitted size, the scale that covers the frame, its drawn size and the box
// it fills once turned. Sizes in pixels; `frame` is the output's (width, height).

import type { Crop, Transform } from "@/shared/api";

import { pyRound } from "./py.ts";

export function kept(width: number, height: number, crop: Crop): [number, number, number, number] {
  const left = pyRound(width * crop.left);
  const right = pyRound(width * (1 - crop.right));
  const top = pyRound(height * crop.top);
  const bottom = pyRound(height * (1 - crop.bottom));
  return [left, top, right - left, bottom - top];
}

export function fitted(width: number, height: number, frame: [number, number]): [number, number] {
  const fit = Math.min(frame[0] / width, frame[1] / height);
  return [width * fit, height * fit];
}

export function coverScale(width: number, height: number, frame: [number, number]): number {
  return Math.max(frame[0] / width, frame[1] / height) / Math.min(frame[0] / width, frame[1] / height);
}

export function drawnSize(width: number, height: number, transform: Transform, frame: [number, number]): [number, number] {
  const [across, down] = fitted(width, height, frame);
  return [even(across * transform.scale * transform.stretch_x), even(down * transform.scale * transform.stretch_y)];
}

export function turnedSize(width: number, height: number, rotation: number): [number, number] {
  const angle = (rotation * Math.PI) / 180;
  const cos = Math.abs(Math.cos(angle));
  const sin = Math.abs(Math.sin(angle));
  return [width * cos + height * sin, width * sin + height * cos];
}

function even(value: number): number {
  return Math.max(2, 2 * pyRound(value / 2));
}
