// The Transition catalogue (backend/app/transitions.py, docs/adr/0012): how each kind is rendered, as
// a recipe around one xfade: optionally a filter chain on the outgoing and on the incoming picture,
// each enabled only over the overlap, then one of xfade's own transitions, by name.

import type { TransitionEvent } from "./planner.ts";
import { fixed, floorDiv, pyRound, pyStr } from "./py.ts";

// One side of a join, as its chain sees it.
export interface Side {
  start: number;
  incoming: boolean;
  width: number;
  height: number;
  name: string;
}

export type SideChain = (event: TransitionEvent, side: Side) => string;

export interface Recipe {
  xfade: string;
  outgoing: SideChain | null;
  incoming: SideChain | null;
}

export const transitionLength = (event: TransitionEvent): number => event.end - event.start;

export const BUILT_INS = [
  "fade", "fadeblack", "fadewhite", "fadegrays", "dissolve",
  "slideleft", "slideright", "slideup", "slidedown",
  "coverleft", "coverright", "coverup", "coverdown",
  "wipeleft", "wiperight", "wipeup", "wipedown", "radial",
  "circleopen", "circleclose", "circlecrop", "rectcrop",
  "vertopen", "horzopen",
  "zoomin", "squeezeh", "squeezev",
  "pixelize", "hblur", "distance", "hlslice",
];

export const STRENGTHS: Record<string, number> = {
  filmburn: 0.6, lightleak: 0.7, rgbsplit: 0.5, blurdissolve: 0.5, whipleft: 0.5, whipright: 0.5, zoomblur: 0.5, spin: 1 / 3, glitch: 0.5,
};

export function strength(event: TransitionEvent): number {
  return event.strength !== null && event.strength !== undefined ? event.strength : STRENGTHS[event.kind];
}

function overlap(event: TransitionEvent, side: Side): string {
  return `enable='between(t,${fixed(side.start, 3)},${fixed(side.start + transitionLength(event), 3)})'`;
}

function peak(event: TransitionEvent, side: Side): string {
  const half = transitionLength(event) / 2;
  return `max(0,1-abs(t-${fixed(side.start + half, 4)})/${fixed(half, 4)})`;
}

function dipped(event: TransitionEvent, side: Side): string {
  const half = transitionLength(event) / 2;
  const colour = (event.colour || "#000000").replace(/^#+/, "");
  if (side.incoming) return `fade=t=in:st=${fixed(side.start + half, 4)}:d=${fixed(half, 4)}:c=0x${colour}`;
  return `fade=t=out:st=${fixed(side.start, 4)}:d=${fixed(half, 4)}:c=0x${colour}`;
}

function burnt(event: TransitionEvent, side: Side): string {
  const heat = strength(event);
  const p = peak(event, side);
  return (
    `eq=brightness='${fixed(0.6 * heat, 3)}*${p}':gamma_r='1+${fixed(1.5 * heat, 3)}*${p}':gamma_b='1/(1+${fixed(1.5 * heat, 3)}*${p})'` +
    `:eval=frame:${overlap(event, side)}`
  );
}

function leaked(event: TransitionEvent, side: Side): string {
  const length = transitionLength(event);
  const name = side.name;
  const alpha = `255*${fixed(strength(event), 3)}*(1-abs(2*T/${fixed(length, 4)}-1))*max(0,1-abs((X/W+Y/H)/2+0.3-1.6*T/${fixed(length, 4)})*2.5)`;
  return (
    `null[${name}p];` +
    `color=c=black@0:s=48x48:r=30:d=${fixed(length, 4)},format=rgba,geq=r=255:g=214:b=150:a='${alpha}',` +
    `scale=${side.width}x${side.height},setpts=PTS+${fixed(side.start, 4)}/TB[${name}l];` +
    `[${name}p][${name}l]overlay=eof_action=pass`
  );
}

function overlapped(event: TransitionEvent, side: Side, filters: string): string {
  const name = side.name;
  const filtered = `${filters},format=yuv420p`;
  let before: string;
  let after: string;
  if (side.incoming) {
    const edge = transitionLength(event);
    before = `trim=end=${fixed(edge, 4)},${filtered}`;
    after = `trim=start=${fixed(edge, 4)},setpts=PTS-STARTPTS`;
  } else {
    before = `trim=end=${fixed(side.start, 4)}`;
    after = `trim=start=${fixed(side.start, 4)},setpts=PTS-STARTPTS,${filtered}`;
  }
  return `split[${name}a][${name}b];[${name}a]${before}[${name}c];[${name}b]${after}[${name}d];[${name}c][${name}d]concat=n=2:v=1:a=0`;
}

function split(event: TransitionEvent, side: Side): string {
  const spread = pyRound((strength(event) * side.width) / 27);
  return overlapped(event, side, `rgbashift=rh=${-spread}:bh=${spread}`);
}

function blurred(event: TransitionEvent, side: Side, sigma: number, across = false): string {
  const length = transitionLength(event);
  const blur = `gblur@${side.name}`;
  const steps = Math.max(2, pyRound(length * 30));
  const commands: string[] = [];
  for (let k = 0; k <= steps; k++) {
    const each = sigma * (1 - Math.abs((2 * k) / steps - 1));
    commands.push(`${fixed(side.start + (length * k) / steps, 4)} ${blur} sigma ${fixed(each, 2)}`);
  }
  return `sendcmd=c='${commands.join(";")}',${blur}=sigma=0${across ? ":sigmaV=0" : ""}:${overlap(event, side)}`;
}

const dissolved: SideChain = (event, side) => blurred(event, side, (strength(event) * side.width) / 27);
const whipped: SideChain = (event, side) => blurred(event, side, (strength(event) * side.width) / 8, true);

function zoomed(event: TransitionEvent, side: Side): string {
  const zoom = `${fixed(0.6 * strength(event), 3)}*${peak(event, side)}`;
  const { width, height } = side;
  return (
    `scale=w='2*trunc(${width}*(1+${zoom})/2)':h='2*trunc(${height}*(1+${zoom})/2)':eval=frame:flags=fast_bilinear,` +
    `crop=${width}:${height}:x='${pyStr(width / 2)}*${zoom}':y='${pyStr(height / 2)}*${zoom}',` +
    blurred(event, side, (strength(event) * side.width) / 54)
  );
}

function spun(event: TransitionEvent, side: Side): string {
  const turns = 0.5 + 1.5 * strength(event);
  const length = transitionLength(event);
  const share = `clip((t-${fixed(side.start, 4)})/${fixed(length, 4)},0,1)`;
  const eased = `(${share}*${share}*(3-2*${share})${side.incoming ? "-1" : ""})`;
  const size = `(1-0.3*${peak(event, side)})`;
  const { width, height } = side;
  return (
    `scale=w='2*trunc(${width}*${size}/2)':h='2*trunc(${height}*${size}/2)':eval=frame:flags=fast_bilinear,` +
    `pad=${width}:${height}:x='(ow-iw)/2':y='(oh-ih)/2':eval=frame,` +
    `rotate=a='${fixed(2 * turns, 4)}*PI*${eased}':c=black:${overlap(event, side)}`
  );
}

function glitched(event: TransitionEvent, side: Side): string {
  const amount = strength(event);
  const spread = pyRound((amount * side.width) / 18);
  return overlapped(event, side, `rgbashift=rh=${-spread}:bh=${spread}:gv=${floorDiv(spread, 3)},noise=alls=${pyRound(60 * amount)}:allf=t+u`);
}

const recipe = (xfade: string, outgoing: SideChain | null = null, incoming: SideChain | null = outgoing): Recipe => ({ xfade, outgoing, incoming });

export const RECIPES: Record<string, Recipe> = {
  ...Object.fromEntries(BUILT_INS.map((kind) => [kind, recipe(kind)])),
  dipcolour: recipe("fade", dipped),
  filmburn: recipe("fade", burnt),
  lightleak: recipe("fade", leaked),
  rgbsplit: recipe("fade", split),
  blurdissolve: recipe("fade", dissolved),
  whipleft: recipe("slideleft", whipped),
  whipright: recipe("slideright", whipped),
  zoomblur: recipe("fade", zoomed),
  spin: recipe("fade", spun),
  glitch: recipe("hlslice", glitched),
};
