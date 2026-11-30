import type { ReactNode } from "react";
import { StyleSheet, View, type ViewStyle } from "react-native";

import type { BlendMode, Grade, Picture, VideoEffect } from "@/shared/api";
import { animatedPicture, type Look } from "@/shared/pages/job/editor/animation";
import { isKeyed, pictureAt } from "@/shared/pages/job/editor/picture";
import { useShown, type Playback } from "@/shared/pages/job/editor/playback";
import { mixBlendMode } from "@/shared/pages/job/editor/videoEffects";
import { drawnAdjust, gradeFilter, GradeLayers } from "./GradeLook";
import { useStageScale } from "./stageContext";
import { pictureView } from "./stageStyle";

// Ported from frontend/src/pages/job/editor/PicturePanel.tsx.

// How often a moving picture is drawn again, per second of the time shown.
const MOVING_FPS = 30;

/**
 * A Picture of the plan drawn on the stage (ADR 0007): a box at its centre as large as it is drawn,
 * turned and flipped. `media` fills it but for what its crop cuts off and its rounded corners, under
 * its border, at the picture's opacity (or `faded`). Its `grade` is drawn on the media alone (an
 * approximation: GradeLook.tsx), its shadow on a layer that isn't turned, its `blend` as the outer
 * layer's mix-blend-mode. Its Video Effects (ADR 0014) are not drawn on a phone.
 *
 * A keyed picture (ADR 0008), or an animated one (`look`), moves with `playback`: drawn again at the
 * time shown, MOVING_FPS times a second of it.
 */
export function PicturePanel({
  picture,
  frame,
  media,
  faded,
  hidden,
  playback,
  look,
  grade,
  blend,
}: {
  picture: Picture;
  frame: { width: number; height: number };
  media: ReactNode;
  faded?: number;
  hidden?: boolean;
  playback?: Playback;
  look?: (time: number) => Look;
  grade?: Grade;
  effects?: VideoEffect[];
  start?: number;
  blend?: BlendMode;
}) {
  const scale = useStageScale();
  const moving = (isKeyed(picture) || !!look) && playback ? playback : undefined;
  const tick = useMovingTick(moving);
  const drawn = moving ? drawnAt(picture, tick === null ? 0 : moving.shownTime, frame, look) : picture;
  const view = pictureView(drawn, scale);
  const adjust = drawnAdjust(grade);
  const filter = gradeFilter(adjust);
  const blended = mixBlendMode(blend) as ViewStyle["mixBlendMode"];
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { filter: view.shadow, opacity: hidden ? 0 : 1, mixBlendMode: blended }]}>
      <View style={view.box}>
        <View style={[StyleSheet.absoluteFill, { overflow: "hidden", opacity: faded ?? view.opacity, borderRadius: view.radius }]}>
          <View style={[view.inner, filter.length ? { filter } : null]}>{media}</View>
          <GradeLayers adjust={adjust} />
          {view.border ? <View style={[StyleSheet.absoluteFill, { borderWidth: view.border.width, borderColor: view.border.colour, borderRadius: view.radius }]} /> : null}
        </View>
      </View>
    </View>
  );
}

/** While `moving`, the time shown in steps of 1/MOVING_FPS (drawing again at each); null otherwise. */
export function useMovingTick(moving: Playback | undefined): number | null {
  const step = useShown(moving ?? STILL, (time) => (moving ? Math.round(time * MOVING_FPS) : -1));
  return moving ? step : null;
}

// A playback that never moves, for a picture that doesn't (hooks are called all the same).
const STILL = { subscribe: () => () => {}, time: 0, shownTime: 0 } as unknown as Playback;

const drawnAt = (picture: Picture, time: number, frame: { width: number; height: number }, look?: (time: number) => Look) =>
  look ? animatedPicture(picture, time, look(time), frame) : pictureAt(picture, time, frame);
