// The pure part of frontend/src/pages/job/advanced/AdvancedTimeline.tsx, for the modules that import it (keep in step).
export interface TimelineView {
  // In pixels from 0 s.
  visible: () => { left: number; right: number };
  // Calls `listener` whenever it scrolls; returns what stops it.
  subscribe: (listener: () => void) => () => void;
  // Scrolled to `left` pixels from 0 s: smoothly, but with reduced motion.
  scrollTo: (left: number) => void;
  // Calls `listener` whenever it is scrolled or zoomed by hand (the wheel, a swipe, its scrollbar,
  // a pinch, the zoom buttons and keys, Zoom to fit); returns what stops it.
  byHand: (listener: () => void) => () => void;
}

// An area on screen, in CSS pixels.
export type Area = { left: number; right: number; top: number; bottom: number };
