// A Transition's kinds, lengths and sounds (backend/app/transition_kinds.py).

export const TRANSITION_KINDS = [
  "fade", "fadeblack", "fadewhite", "fadegrays", "dipcolour", "dissolve", "blurdissolve",
  "slideleft", "slideright", "slideup", "slidedown", "coverleft", "coverright", "coverup", "coverdown", "whipleft", "whipright",
  "wipeleft", "wiperight", "wipeup", "wipedown", "radial", "circleopen", "circleclose", "circlecrop", "rectcrop", "vertopen", "horzopen",
  "zoomin", "squeezeh", "squeezev", "zoomblur", "spin", "filmburn", "lightleak", "glitch", "rgbsplit", "pixelize", "hblur", "distance",
  "hlslice",
] as const;
export type TransitionKind = (typeof TRANSITION_KINDS)[number];

export const TRANSITION_SECS: [number, number] = [0.1, 3.0];
export const TRANSITION_DEFAULT_SECS = 0.5;

export const TRANSITION_SOUNDS = ["linear", "equal_power", "cut"] as const;
export type TransitionSound = (typeof TRANSITION_SOUNDS)[number];
