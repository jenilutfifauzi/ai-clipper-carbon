// Ported from frontend/src/pages/job/editor/GradeFilters.tsx (keep in step with the web). The web draws a
// Grade (ADR 0013) and the Video Effects (ADR 0014) as SVG filters that CSS refers to; React Native
// has no SVG filter over a view or a video. So here the filters themselves (GradeFilters,
// EffectFilters, GradeFilter) define nothing, and what refers to them draws GradeLook.tsx's
// approximation instead: a Grade's tones as the view's `filter`, its warmth, tint, fade and vignette as
// layers over it. The Video Effects are not drawn in the phone's preview (the render has them).
import { createContext, useContext, type ReactNode } from "react";
import { StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";

import type { Grade, VideoEffect } from "@/shared/api";
import { vignetteBackground, foldGrade } from "@/shared/pages/job/editor/grading";
import type { Playback } from "@/shared/pages/job/editor/playback";
import type { Box } from "@/shared/pages/job/editor/videoEffects";
import { drawnAdjust, gradeFilter, Graded } from "./GradeLook";

// Whether the player shows the original: every Grade dropped (the before view, while its button is held).
const Original = createContext(false);

/**
 * `children` drawn as the original while `on` (the before view): every Grade-drawing piece of the
 * preview under it reads this one flag (`useOriginal`) and draws nothing of its Grade. Nothing
 * remounts: only their `filter` styles and layers go, so the videos play on.
 */
export function ShowOriginal({ on, children }: { on: boolean; children: ReactNode }) {
  return <Original.Provider value={on}>{children}</Original.Provider>;
}

/** Whether the preview is drawn as the original, every Grade dropped (ShowOriginal). */
export const useOriginal = () => useContext(Original);

// The playback whose time shown the Video Effects that change with time follow (EffectsClock).
const Clock = createContext<Playback | null>(null);

/**
 * `children` with their Video Effects that change with time following `playback`, as on the web. The
 * phone draws no Video Effects yet; the clock is kept so that the preview's tree is the web's.
 */
export function EffectsClock({ playback, children }: { playback: Playback; children: ReactNode }) {
  return <Clock.Provider value={playback}>{children}</Clock.Provider>;
}

/** The playback the Video Effects follow (EffectsClock), or null. */
export const useEffectsClock = () => useContext(Clock);

type Filter = NonNullable<ViewStyle["filter"]>;

/** The view `filter` that draws `grade`'s tones (GradeLook's approximation), or none while the original is shown. */
export function useGradeFilter(grade: Grade | null | undefined): Filter | undefined {
  const original = useOriginal();
  if (original) return undefined;
  const filter = gradeFilter(drawnAdjust(grade));
  return filter.length ? filter : undefined;
}

/**
 * The `filter` of a Segment's whole frame: its Grade's (`useGradeFilter`). The web adds its Video
 * Effects' after it; the phone draws none (see above), so `effects` and `start` change nothing yet.
 */
export function useFrameFilter(grade: Grade | null | undefined, effects?: VideoEffect[], start = 0): Filter | undefined {
  void effects;
  void start;
  return useGradeFilter(grade);
}

/** The web's SVG filters for the Grades of `grades`: nothing to define on a phone (see above). */
export function GradeFilters({ grades }: { grades: (Grade | null | undefined)[] }) {
  void grades;
  return null;
}

/** The web's SVG filters for the Video Effects of `items`: nothing to define on a phone (see above). */
export function EffectFilters({ items }: { items: { effects?: VideoEffect[]; box: Box; start?: number }[] }) {
  void items;
  return null;
}

/** The web's SVG filter `id` that draws `grade`: nothing to define on a phone (see above). */
export function GradeFilter(props: { id: string; grade: Grade | null; mix?: number; effects?: VideoEffect[]; box?: Box; start?: number }) {
  void props;
  return null;
}

/**
 * The vignette of `grade` (ADR 0013): the web's radial gradient as a layer over the graded picture,
 * filling its parent; nothing without one, or while the original is shown.
 */
export function GradeVignette({ grade }: { grade: Grade | null | undefined }) {
  const original = useOriginal();
  const background = vignetteBackground(foldGrade(grade)?.vignette ?? 0);
  if (!background || original) return null;
  return <View pointerEvents="none" style={[StyleSheet.absoluteFill, { experimental_backgroundImage: background }]} />;
}

/**
 * The Source's panels (the decks', or a Transition's ghost's) in a Segment's `grade` (ADR 0013), or
 * the whole Main Track in the Candidate's Grade: drawn over black, as the render pads a panel, so that
 * they reach the whole frame, the Grade's layers over them. As they are without one, or while the
 * original is shown. `effects` and `start` are the web's Video Effects, which the phone does not draw.
 */
export function DecksGraded({
  grade,
  effects,
  start,
  style,
  children,
}: {
  grade: Grade | undefined;
  effects?: VideoEffect[];
  start?: number;
  // Its own style (a cut-out Segment's panels drop the black for their Background, MatteMask.tsx).
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  void effects;
  void start;
  const original = useOriginal();
  if (original || !drawnAdjust(grade)) return <View style={[StyleSheet.absoluteFill, style]}>{children}</View>;
  return (
    <Graded grade={grade} style={[{ backgroundColor: "#000" }, style]}>
      {children}
    </Graded>
  );
}
