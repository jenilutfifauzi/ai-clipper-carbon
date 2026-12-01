import type { GestureResponderEvent, ViewProps } from "react-native";

import type { Placed, Point } from "@/shared/pages/job/editor/pictureGestures";

// The stage's gestures on a phone: React Native's responder events in place of the web's pointer
// events. A handle knows where it is on the frame (its box, in output pixels, turned as drawn), so
// the frame point of a touch on it is its box's centre plus where on the box it landed (locationX/Y,
// in the handle's own unturned axes), turned with it. Every later point is that first one moved as
// far as the finger has moved on the screen (pageX/Y), so a stage inside a scrolled page needs no
// measuring. Each finger is known by its identifier, the web's pointerId.

/** A finger on the stage: its identifier and where it is on the frame, in output pixels. */
export interface FingerAt {
  id: number;
  point: Point;
}

/** What a handle does with the fingers that hold it. */
export interface TouchHandlers {
  // The first finger down on the handle, where it is.
  down: (finger: FingerAt) => void;
  // The fingers that moved, where each is now.
  move: (fingers: FingerAt[]) => void;
  // Another finger down while the first holds (anywhere on the screen: the handle holds it too).
  more?: (finger: FingerAt) => void;
  // A finger lifted; `last` when none is left.
  up: (finger: FingerAt, last: boolean) => void;
  // Taken away (the system, a scroll view, an unmount): dropped.
  cancel: () => void;
}

// Each handle's gesture, by its key, kept across renders: a handle drawn again mid-gesture (as it is
// moved) gets new props, which the responder system calls from then on.
const held = new Map<string, { anchor: { pageX: number; pageY: number; at: Point; scale: number } | null; known: Set<number> }>();

/**
 * The responder props of handle `key` drawn as `box` (output pixels) on a stage `scale` dp per output
 * pixel. It takes the touch and keeps it (a scroll view doesn't take it over), and blocks the native
 * responders (Android's) from taking it while it holds.
 */
export function touchProps(key: string, box: Placed, scale: number, handlers: TouchHandlers): ViewProps {
  let state = held.get(key);
  if (!state) held.set(key, (state = { anchor: null, known: new Set() }));
  const known = state.known;
  const self = state;
  const onFrame = (pageX: number, pageY: number): Point => {
    const anchor = self.anchor;
    if (!anchor) return { x: 0, y: 0 };
    return { x: anchor.at.x + (pageX - anchor.pageX) / anchor.scale, y: anchor.at.y + (pageY - anchor.pageY) / anchor.scale };
  };
  return {
    onStartShouldSetResponder: () => true,
    onResponderTerminationRequest: () => false,
    onResponderGrant: (event: GestureResponderEvent) => {
      const { locationX, locationY, pageX, pageY, identifier } = event.nativeEvent;
      const dx = locationX / scale - box.width / 2;
      const dy = locationY / scale - box.height / 2;
      const angle = (box.rotation * Math.PI) / 180;
      const at = { x: box.x + dx * Math.cos(angle) - dy * Math.sin(angle), y: box.y + dx * Math.sin(angle) + dy * Math.cos(angle) };
      self.anchor = { pageX, pageY, at, scale };
      known.clear();
      known.add(Number(identifier));
      handlers.down({ id: Number(identifier), point: at });
      // Android: no native responder (a scroll view) takes the touch while this holds it.
      return true;
    },
    onResponderStart: (event: GestureResponderEvent) => {
      for (const touch of event.nativeEvent.changedTouches) {
        const id = Number(touch.identifier);
        if (known.has(id)) continue;
        known.add(id);
        handlers.more?.({ id, point: onFrame(touch.pageX, touch.pageY) });
      }
    },
    onResponderMove: (event: GestureResponderEvent) => {
      const fingers = event.nativeEvent.touches
        .filter((touch) => known.has(Number(touch.identifier)))
        .map((touch) => ({ id: Number(touch.identifier), point: onFrame(touch.pageX, touch.pageY) }));
      if (fingers.length) handlers.move(fingers);
    },
    onResponderEnd: (event: GestureResponderEvent) => {
      const left = event.nativeEvent.touches.length;
      for (const touch of event.nativeEvent.changedTouches) {
        const id = Number(touch.identifier);
        if (!known.delete(id)) continue;
        handlers.up({ id, point: onFrame(touch.pageX, touch.pageY) }, left === 0 || known.size === 0);
      }
    },
    onResponderRelease: (event: GestureResponderEvent) => {
      // A finger whose end wasn't reported on its own (onResponderEnd) is lifted here.
      for (const touch of event.nativeEvent.changedTouches) {
        const id = Number(touch.identifier);
        if (known.delete(id)) handlers.up({ id, point: onFrame(touch.pageX, touch.pageY) }, true);
      }
      self.anchor = null;
      known.clear();
    },
    onResponderTerminate: () => {
      self.anchor = null;
      known.clear();
      handlers.cancel();
    },
  };
}

/** A handle's box on the frame when it isn't turned: an output-pixel box's centre and size. */
export const unturned = (box: { x: number; y: number; width: number; height: number }): Placed => ({
  x: box.x + box.width / 2,
  y: box.y + box.height / 2,
  width: box.width,
  height: box.height,
  rotation: 0,
});
