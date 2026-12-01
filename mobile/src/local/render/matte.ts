// The pure part of backend/app/matte.py the planner reads a Matte by: which pieces hold a range's
// frames (`mattePieces`) and which piece and frame hold a time (`matteFrame`). No Matte is made on the
// phone (the person model isn't there): these only name what a cut-out picture would read.

import { pyRound } from "./py.ts";

export const MATTES_DIR = "mattes";
export const PIECE_SECS = 10;
export const FALLBACK_FPS = 30.0;

export const matteRate = (fps: number): number => (fps > 0 ? fps : FALLBACK_FPS);

export function mattePieces(start: number, end: number, duration: number, given: number): number[] {
  const fps = matteRate(given);
  const final = Math.max(1, pyRound(duration * fps)) - 1;
  const first = Math.min(Math.floor(start * fps + 0.5), final);
  const last = Math.min(Math.max(first, Math.ceil(start * fps - 1e-6), Math.ceil(Math.min(end, duration) * fps - 1e-6) - 1), final);
  const pieces: number[] = [];
  for (let piece = matteFrame(first / fps, fps)[0]; piece < matteFrame(last / fps, fps)[0] + 1; piece += PIECE_SECS) pieces.push(piece);
  return pieces;
}

export function matteFrame(source: number, given: number): [number, number] {
  const fps = matteRate(given);
  const index = Math.floor(source * fps + 0.5);
  let piece = Math.trunc(Math.floor(index / fps / PIECE_SECS)) * PIECE_SECS;
  while (piece > 0 && index < pyRound(piece * fps)) piece -= PIECE_SECS;
  while (index >= pyRound((piece + PIECE_SECS) * fps)) piece += PIECE_SECS;
  return [piece, index - pyRound(piece * fps)];
}
