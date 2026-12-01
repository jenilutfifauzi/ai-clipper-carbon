import { useRef, useState } from "react";
import { StyleSheet, View } from "react-native";

import type { RenderPlan } from "@/shared/api";
import type { Placed } from "@/shared/pages/job/editor/pictureGestures";
import { gripsOnFrame } from "@/shared/pages/job/editor/stagePicture";
import { BOX_EDGES, boxGrab, type BoxEdge, type BoxGrab } from "@/shared/pages/job/editor/textBox";
import { dotAt, turnedBox } from "./stageStyle";
import { touchProps } from "./touch";

// Ported from frontend/src/pages/job/editor/TextBoxGrips.tsx, by touch.

let drags = 0;
// A finger's hit area round a Grip, in dp.
const HIT = 36;

/**
 * The box Grips of a Text Layer picked alone, on its area as drawn (`box`: its centre, its size
 * scaled `scale` times, turned), pulled in from off the stage `inset` frame pixels: its sides set its
 * wrap width and its top and bottom its fixed height, about its middle and along its own axes. While
 * one is dragged, and once let go until the next plan, the box it sets is outlined. A drag is saved
 * once, when it is let go (`onBox`, the length in the layer's own pixels). `stageScale` is the
 * stage's dp per output pixel (the web reads the pointer's place off the stage instead).
 */
export function TextBoxGrips({
  plan,
  box,
  scale,
  inset,
  stageScale,
  onBox,
}: {
  plan: RenderPlan;
  box: Placed;
  scale: number;
  inset: number;
  stageScale: number;
  onBox: (edge: BoxEdge, length: number, group: string) => void;
}) {
  const grab = useRef<{ pointer: number; grab: BoxGrab } | null>(null);
  const [drawn, setDrawn] = useState<{ box: Placed; plan: RenderPlan; held: boolean } | null>(null);
  const outline = drawn && (drawn.held || drawn.plan === plan) ? drawn.box : null;
  const shown = outline ?? box;
  const on = gripsOnFrame(shown, plan, 0, inset);
  const unit = 1 / stageScale;

  const handlers = (edge: BoxEdge) =>
    touchProps(`box:${edge}`, { x: on[edge].x, y: on[edge].y, width: HIT * unit, height: HIT * unit, rotation: shown.rotation }, stageScale, {
      down: (finger) => {
        grab.current = { pointer: finger.id, grab: boxGrab(box, edge, finger.point, scale) };
      },
      move: (fingers) => {
        const held = grab.current;
        const finger = fingers.find((each) => each.id === held?.pointer);
        if (!held || !finger) return;
        setDrawn({ box: held.grab.move(finger.point), plan, held: true });
      },
      up: (finger) => {
        const held = grab.current;
        if (!held || held.pointer !== finger.id) return;
        grab.current = null;
        const length = held.grab.end();
        if (length === null) {
          setDrawn(null);
          return;
        }
        setDrawn((old) => old && { ...old, held: false });
        onBox(edge, length, `drag:stage-box:${++drags}`);
      },
      cancel: () => {
        grab.current = null;
        setDrawn(null);
      },
    });

  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      {outline ? (
        <View
          pointerEvents="none"
          style={[turnedBox([outline.x, outline.y], outline.width, outline.height, outline.rotation, stageScale), { borderWidth: 2, borderColor: "#ff9f0a", borderStyle: "dashed" }]}
        />
      ) : null}
      {BOX_EDGES.map((edge) => (
        <View key={edge} {...handlers(edge)} style={[dotAt(on[edge], HIT, HIT, shown.rotation, stageScale), { alignItems: "center", justifyContent: "center" }]}>
          <View
            pointerEvents="none"
            style={[
              { borderRadius: 999, borderWidth: 2, borderColor: "#ff9f0a", backgroundColor: "#ffffff" },
              edge === "top" || edge === "bottom" ? { width: 22, height: 10 } : { width: 10, height: 22 },
            ]}
          />
        </View>
      ))}
    </View>
  );
}
